import { isPrototypePollutingKey, pathTraversesPrototype } from "@corabase/utils";

/**
 * Make `holder[slot]` an array or an object to write into, unless it is one.
 *
 * A file can carry a plain column and nested ones under the same name — `tags`
 * beside `tags[0]`, `address` beside `address.city`. The nested columns win:
 * they say what shape the value has, and writing an index or a key into the
 * text a plain column left there threw (strict mode), which failed the whole
 * file.
 */
function containerAt(holder: { [key: string]: any }, slot: string | number, kind: "array" | "object", column: string): void {
    const existing = holder[slot];
    if (existing !== null && typeof existing === "object") return;
    if (existing !== undefined && existing !== null && existing !== "") {
        console.warn(`Column "${column}" nests under "${String(slot)}", which another column set to a plain value; the nested columns are kept`);
    }
    holder[slot] = kind === "array" ? [] : {};
}

/**
 * Take an object with keys of type `address.street`, `address.city` and
 * convert it to an object with nested objects like `{ address: { street: ..., city: ... } }`
 *
 * Keys here are the **header row of an uploaded file**, so they are attacker
 * data. `res["__proto__"] = …` is the prototype setter rather than an own
 * property, so a column named `__proto__.polluted` walked out of the accumulator
 * and wrote onto `Object.prototype` for the life of the tab — and
 * `constructor.prototype.x` threw a `TypeError` that surfaced as an unreadable
 * file. Such a column is refused, not sanitised, the way `setIn` settled it
 * (`docs/bug-classes.md` class 22).
 *
 * A file spreads a list into as many columns as its longest one needs, so the
 * blank cells after a row's last item are the width of the file, not items:
 * they are left out, and a list blank in every column reads as one blank cell,
 * which sets nothing. A blank between two items keeps its place.
 *
 * @param flatObj
 */
export function unflattenObject(flatObj: { [key: string]: any }) {
    const nestedObj: { [key: string]: any } = {};
    const blankItems: string[] = [];
    for (const key of Object.keys(flatObj)) {
        // The string form, so `toPath` rewrites `__proto__[0]` to a `__proto__`
        // segment too — the bracket branch below writes through the same setter.
        if (pathTraversesPrototype(key)) {
            console.warn(`Skipping column "${key}": a header may not reach the prototype chain`);
        } else if (isBlankCell(flatObj[key]) && headerPath(key).some(part => INDEXED_KEY.test(part))) {
            blankItems.push(key);
        } else {
            writeColumn(nestedObj, key, flatObj[key], false);
        }
    }
    // After every other column, so each list has the length its items give it.
    for (const key of blankItems) writeColumn(nestedObj, key, flatObj[key], true);
    return nestedObj;
}

/**
 * The keys a column's header names, outermost first: `address.street` is a
 * field of `address`. A dot that belongs to the words — `Tel.`, `Order No.`,
 * `No. of items` — leaves an empty or padded part, which no field is named, so
 * that header is one key. Split, it listed a column `Tel` the file does not
 * have, and a column of that name lost its values to it.
 */
function headerPath(header: string): string[] {
    const parts = header.split(".");
    return parts.every(part => part !== "" && part === part.trim()) ? parts : [header];
}

/** `tags[0]`: the name of a list and a position in it. */
const INDEXED_KEY = /^(.+)\[(\d+)\]$/;

function isBlankCell(value: unknown): boolean {
    return value === "" || value === null || value === undefined;
}

/**
 * Write one column into the nested row. A blank item (`blankItem`) is written
 * only where the list reaches past it, and never makes a list of its own.
 */
function writeColumn(nestedObj: { [key: string]: any }, key: string, value: unknown, blankItem: boolean): void {
    let currentObj = nestedObj;
    const keyParts = headerPath(key);
    for (const [i, keyPart] of keyParts.entries()) {
        const isLast = i === keyParts.length - 1;
        const indexed = INDEXED_KEY.exec(keyPart);
        if (indexed) {
            const mainPropertyName = indexed[1];
            const index = parseInt(indexed[2], 10);

            if (blankItem) {
                const list = currentObj[mainPropertyName];
                if (!Array.isArray(list)) {
                    currentObj[mainPropertyName] ??= "";
                    return;
                }
                if (index >= list.length) return;
            }
            containerAt(currentObj, mainPropertyName, "array", key);

            if (isLast) {
                // A blank `links[0]` beside `links[0].label` is no conflict.
                if (!blankItem || currentObj[mainPropertyName][index] === undefined) {
                    currentObj[mainPropertyName][index] = value;
                }
            } else {
                containerAt(currentObj[mainPropertyName], index, "object", key);
                currentObj = currentObj[mainPropertyName][index];
            }
        } else if (!isLast) {
            containerAt(currentObj, keyPart, "object", key);
            currentObj = currentObj[keyPart];
        } else if (currentObj[keyPart] !== null && typeof currentObj[keyPart] === "object") {
            // Nested columns already gave this name its shape; see `containerAt`.
            console.warn(`Column "${key}" is a plain value where nested columns already are; the nested columns are kept`);
        } else {
            currentObj[keyPart] = value;
        }
    }
}

/**
 * Read a text cell as the number, boolean or array it spells, when it spells
 * one exactly — so the type inference sees `12`, `true` and the export's
 * `["a","b"]` for what they are.
 *
 * Only a cell that is the canonical JSON of its value is read: `JSON.stringify`
 * of the result must give back the cell's text. That makes the read lossless,
 * and the import coerces each value against the property it lands in only
 * later — a string property turns it back into exactly the text in the file.
 * Anything else stays the text it was: `1.10`, `00123`, `1E3`, a twenty-digit
 * SKU that a double cannot hold, the word `null`, and a cell with quotes in it.
 * So does an object: the import flattens objects into `a.b` columns, which
 * would scatter a string property's JSON text into columns that do not exist.
 */
function parseCanonicalJsonCell(cell: unknown): unknown {
    if (typeof cell !== "string") return cell;
    // The canonical JSON of a number, boolean or array starts with `-`, a
    // digit, `t`, `f` or `[` — nothing else can pass the round trip below. Text
    // is most of a file, and `JSON.parse` on text throws: the throw was over
    // half of the main-thread time of reading one.
    if (!couldBeCanonicalJson(cell.charCodeAt(0))) return cell;
    let parsed: unknown;
    try {
        parsed = JSON.parse(cell);
    } catch (e) {
        return cell;
    }
    const readable = typeof parsed === "number" || typeof parsed === "boolean" || Array.isArray(parsed);
    return readable && JSON.stringify(parsed) === cell ? parsed : cell;
}

function couldBeCanonicalJson(firstChar: number): boolean {
    return firstChar === 45 /* - */
        || (firstChar >= 48 && firstChar <= 57) /* 0-9 */
        || firstChar === 116 /* t */
        || firstChar === 102 /* f */
        || firstChar === 91; /* [ */
}

export function mapJsonParse(obj: Record<string, any>) {
    return Object.keys(obj).reduce((acc: Record<string, any>, key) => {
        // Same header row, same setter: `acc["__proto__"] = value` replaces the
        // accumulator's prototype instead of adding a column.
        if (isPrototypePollutingKey(key)) {
            console.warn(`Skipping column "${key}": a header may not reach the prototype chain`);
            return acc;
        }
        acc[key] = parseCanonicalJsonCell(obj[key]);
        return acc;
    }, {});
}
