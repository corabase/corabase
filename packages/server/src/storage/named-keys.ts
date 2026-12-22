/**
 * Which of a set of stored objects a text names: what the orphan scan
 * (`maintenance.ts`) reads every string of every row with. What it misses is
 * deleted, so it errs one way only: a key found anywhere in the text counts as
 * named, whatever stands around it.
 */

/** How many of a key's last characters find it. More makes chance hits rarer. */
const TAIL_LENGTH = 8;

/** Whether a character continues a file name, so a key ending there is only the start of a longer one. */
function isWordCode(code: number): boolean {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

/** Whether a name can start at `at`: the text's start, after punctuation, or after a JSON escape (`\n`). */
function startsName(text: string, at: number): boolean {
    if (at === 0 || !isWordCode(text.charCodeAt(at - 1)) || !isWordCode(text.charCodeAt(at))) return true;
    return at >= 2 && text[at - 2] === "\\" && "bfnrt".includes(text[at - 1]);
}

const unescapeJson = (text: string): string => text
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\+[bfnrt]/g, " ")
    .replace(/\\+([^\\])/g, "$1");

const ENTITIES: Readonly<Record<string, string>> = {
    "&amp;": "&", "&quot;": "\"", "&#34;": "\"", "&#39;": "'", "&#x27;": "'", "&apos;": "'"
};
const decodeEntities = (text: string): string =>
    text.replace(/&(?:amp|quot|apos|#34|#39|#x27);/g, entity => ENTITIES[entity]);

/** Decodes what decodes: a stray `%` in the text leaves the rest of it readable. */
const decodePercent = (text: string): string => text.replace(/(?:%[0-9a-fA-F]{2})+/g, (encoded) => {
    try {
        return decodeURIComponent(encoded);
    } catch {
        return encoded;
    }
});

/** Which spellings are worth undoing for a set of keys: see {@link readingsOf}. */
interface KeyCharacters {
    /** Some key has a character that HTML writes as an entity. */
    entities: boolean;
    /** Some key has a space, which a query string writes as `+`. */
    spaces: boolean;
}

/**
 * The text as it is, and as it reads once what it may be written in is undone:
 * JSON kept in a text column, HTML, a URL, and a URL inside another's query
 * (which encodes it twice). Each is read, since a key may hold a `%` or a `\`
 * of its own.
 *
 * An entity and a `+` are undone only for keys that hold what they stand for:
 * for any other they are punctuation around the name either way.
 */
function readingsOf(text: string, keysHave: KeyCharacters): Set<string> {
    const readings = new Set([text]);
    let latest = text;
    const undo = (mark: string, decode: (text: string) => string) => {
        if (!latest.includes(mark)) return;
        latest = decode(latest);
        readings.add(latest);
    };
    undo("\\", unescapeJson);
    if (keysHave.entities) undo("&", decodeEntities);
    undo("%", decodePercent);
    undo("%", decodePercent);
    if (keysHave.spaces) undo("+", value => value.replace(/\+/g, " "));
    return readings;
}

/** Slots of the tables below. Two characters share a slot at worst, which costs a look and misses nothing. */
const TABLE_SIZE = 1 << 16;
const pairSlot = (first: number, last: number): number => ((first << 8) ^ last) & (TABLE_SIZE - 1);

/**
 * A function that calls `visit` with every position of a text where the last
 * characters are those of some key, and with some positions where they are not.
 * It never leaves one out.
 *
 * Nearly every position of nearly every text ends no key, so most are not
 * looked at (Wu-Manber): the two characters at a position say how far on the
 * next key could end, which is past the keys' last characters altogether when
 * no key has that pair among them.
 *
 * @param keys of two characters or more.
 */
function tailFinder(keys: readonly string[]): (text: string, visit: (end: number) => void) => void {
    if (keys.length === 0) return () => undefined;
    const window = keys.reduce((shortest, key) => Math.min(shortest, key.length), TAIL_LENGTH);
    const skip = new Uint8Array(TABLE_SIZE).fill(window - 1);
    for (const key of keys) {
        for (let left = 0; left < window - 1; left++) {
            const last = key.length - 1 - left;
            const slot = pairSlot(key.charCodeAt(last - 1), key.charCodeAt(last));
            if (skip[slot] > left) skip[slot] = left;
        }
    }
    return (text, visit) => {
        let last = window - 1;
        while (last < text.length) {
            const step = skip[pairSlot(text.charCodeAt(last - 1), text.charCodeAt(last))];
            if (step === 0) visit(last + 1);
            last += step || 1;
        }
    };
}

/**
 * A function that removes from `keys` every key a text names — alone, in a
 * URL of any host, in Markdown, HTML, a list or JSON, encoded or not.
 *
 * A key is looked for wherever a name can end: by its last characters, then by
 * the lengths of the keys that end so. The cost follows the text and the
 * number of different key lengths, never the number of keys.
 */
export function namedKeyRemover(keys: Set<string>): (text: string) => void {
    /** The lengths of the keys ending in each tail. */
    const lengthsByTail = new Map<string, Set<number>>();
    /** Every tail's length: {@link TAIL_LENGTH}, and those of the keys shorter than it. */
    const tailLengths = new Set<number>();
    let shortest = Infinity;
    for (const key of keys) {
        const tail = key.slice(-TAIL_LENGTH);
        tailLengths.add(tail.length);
        const lengths = lengthsByTail.get(tail);
        if (lengths) lengths.add(key.length);
        else lengthsByTail.set(tail, new Set([key.length]));
        shortest = Math.min(shortest, key.length);
    }
    const all = [...keys];
    const findTails = tailFinder(all.filter(key => key.length > 1));
    const keysHave: KeyCharacters = {
        entities: all.some(key => /[&"']/.test(key)),
        spaces: all.some(key => key.includes(" "))
    };
    const single = all.filter(key => key.length === 1);

    return (text) => {
        // No reading is longer than the text itself.
        if (keys.size === 0 || text.length < shortest) return;
        for (const reading of readingsOf(text, keysHave)) {
            const removeEndingAt = (end: number) => {
                if (end < reading.length && isWordCode(reading.charCodeAt(end)) && isWordCode(reading.charCodeAt(end - 1))) return;
                for (const tailLength of tailLengths) {
                    if (tailLength > end) continue;
                    const lengths = lengthsByTail.get(reading.slice(end - tailLength, end));
                    if (!lengths) continue;
                    for (const length of lengths) {
                        if (length <= end && startsName(reading, end - length)) keys.delete(reading.slice(end - length, end));
                    }
                }
            };
            findTails(reading, removeEndingAt);
            for (const key of single) {
                for (let at = reading.indexOf(key); keys.has(key) && at !== -1; at = reading.indexOf(key, at + 1)) removeEndingAt(at + 1);
            }
        }
    };
}
