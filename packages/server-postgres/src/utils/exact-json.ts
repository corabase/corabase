/** A JSON string, or a JSON number: matched together so digits inside a string are passed over. */
const STRING_OR_NUMBER = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/**
 * `JSON.parse`, with an integer a double cannot hold kept as its digits.
 *
 * Postgres writes a `bigint` into JSON as a bare number, and `JSON.parse`
 * rounds one past 2^53 to its neighbour: the key of another row.
 */
export function parseJsonKeepingIntegers(text: string): unknown {
    return JSON.parse(text.replace(STRING_OR_NUMBER, token =>
        /^-?\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? `"${token}"` : token));
}
