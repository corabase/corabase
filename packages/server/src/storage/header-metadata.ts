/**
 * An object's custom metadata as HTTP headers carry it: S3 and the platform
 * store keep each entry in an `x-amz-meta-<name>` header, and a header holds
 * ASCII. Node refuses to send most of what is not, and what it does send as
 * Latin-1 (`é`) no longer matches the signature, which S3 reports as bad
 * credentials.
 *
 * A text a header can hold is stored as it is. Any other is percent-encoded
 * behind a mark, `UTF-8''caf%C3%A9`, as RFC 8187 writes such a text in a
 * header. The mark is what tells it from one a project percent-encoded itself,
 * so what is stored already reads back unchanged. The rare text that would read
 * as a marked one is encoded too, which is what makes reading back exact.
 */

/** Marked and percent-encoded, `(` and `)` too: legal in a URL, not in a header's name. */
const encode = (text: string, kind: HeaderText): string =>
    kind.mark + encodeURIComponent(text).replace(/[()]/g, char => char === "(" ? "%28" : "%29");

/** What a kind of header text may hold as it is, what marks an encoded one, and how it comes back. */
interface HeaderText {
    plain: RegExp;
    mark: string;
    /** A name comes back in lower case, `%C3` as `%c3`. */
    received(text: string): string;
}
const VALUE: HeaderText = { plain: /^[\x20-\x7e]*$/, mark: "UTF-8''", received: text => text };
/** RFC 9110's `token`. */
const NAME: HeaderText = { plain: /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, mark: "utf-8''", received: text => text.toLowerCase() };

/** What `stored` encodes, or `undefined` when it is not the encoding of a text that needs one. */
function encodedText(stored: string, kind: HeaderText): string | undefined {
    if (!stored.startsWith(kind.mark)) return undefined;
    let text: string;
    try {
        text = decodeURIComponent(stored.slice(kind.mark.length));
    } catch {
        return undefined;
    }
    if (kind.received(encode(text, kind)) !== kind.received(stored)) return undefined;
    return needsEncoding(text, kind) ? text : undefined;
}

function needsEncoding(text: string, kind: HeaderText): boolean {
    return !kind.plain.test(text) || encodedText(text, kind) !== undefined;
}

export const toHeaderValue = (value: string): string => needsEncoding(value, VALUE) ? encode(value, VALUE) : value;
export const fromHeaderValue = (stored: string): string => encodedText(stored, VALUE) ?? stored;
export const toHeaderName = (name: string): string => needsEncoding(name, NAME) ? encode(name, NAME) : name;
export const fromHeaderName = (stored: string): string => encodedText(stored, NAME) ?? stored;
