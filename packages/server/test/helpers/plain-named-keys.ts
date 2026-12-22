/**
 * `namedKeyRemover` as it was first written: every position a name can end at
 * is tried, in every reading of the text. Slow and plain, so it is what the
 * fast one is held against (`storage-named-keys.test.ts`) — a key only this
 * one finds is a file the orphan sweep would delete while a row names it.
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
    .replace(/\\+([^\\])/g, (_, char: string) => "bfnrt".includes(char) ? " " : char);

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

/**
 * The text as it is, and as it reads once what it may be written in is undone:
 * JSON kept in a text column, HTML, a URL, and a URL inside another's query
 * (which encodes it twice). Each is read, since a key may hold a `%` or a `\`
 * of its own.
 */
function readingsOf(text: string): Set<string> {
    const readings = new Set([text]);
    let latest = text;
    const undo = (mark: string, decode: (text: string) => string) => {
        if (!latest.includes(mark)) return;
        latest = decode(latest);
        readings.add(latest);
    };
    undo("\\", unescapeJson);
    undo("&", decodeEntities);
    undo("%", decodePercent);
    undo("%", decodePercent);
    undo("+", value => value.replace(/\+/g, " "));
    return readings;
}

/**
 * A function that removes from `keys` every key a text names — alone, in a
 * URL of any host, in Markdown, HTML, a list or JSON, encoded or not.
 *
 * A key is looked for wherever a name can end: by its last characters, then by
 * the lengths of the keys that end so. The cost follows the text and the
 * number of different key lengths, never the number of keys.
 */
export function plainNamedKeyRemover(keys: Set<string>): (text: string) => void {
    /** The lengths of the keys ending in each tail. */
    const lengthsByTail = new Map<string, Set<number>>();
    /** Every tail's length: {@link TAIL_LENGTH}, and those of the keys shorter than it. */
    const tailLengths = new Set<number>();
    for (const key of keys) {
        const tail = key.slice(-TAIL_LENGTH);
        tailLengths.add(tail.length);
        const lengths = lengthsByTail.get(tail);
        if (lengths) lengths.add(key.length);
        else lengthsByTail.set(tail, new Set([key.length]));
    }

    return (text) => {
        if (keys.size === 0) return;
        for (const reading of readingsOf(text)) {
            for (let end = 1; end <= reading.length; end++) {
                if (end < reading.length && isWordCode(reading.charCodeAt(end)) && isWordCode(reading.charCodeAt(end - 1))) continue;
                for (const tailLength of tailLengths) {
                    if (tailLength > end) continue;
                    const lengths = lengthsByTail.get(reading.slice(end - tailLength, end));
                    if (!lengths) continue;
                    for (const length of lengths) {
                        if (length <= end && startsName(reading, end - length)) keys.delete(reading.slice(end - length, end));
                    }
                }
            }
        }
    };
}
