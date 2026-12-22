/**
 * An object's custom metadata as HTTP headers carry it: S3 and the platform
 * store keep each entry in an `x-amz-meta-<name>` header, and a header holds
 * ASCII. Node refuses to send most of what is not, and what it does send as
 * Latin-1 (`é`) no longer matches the signature, which S3 reports as bad
 * credentials.
 *
 * A text a header can hold is stored as it is, so what is stored already, `%`
 * included, reads back unchanged. Any other is percent-encoded. So is the rare
 * text that would read as an encoded one, which is what makes reading back
 * exact.
 */

/** Percent-encoded, `(` and `)` too: legal in a URL, not in a header's name. */
const encode = (text: string): string =>
    encodeURIComponent(text).replace(/[()]/g, char => char === "(" ? "%28" : "%29");

/** What a kind of header text may hold as it is, and how it comes back. */
interface HeaderText {
    plain: RegExp;
    /** A name comes back in lower case, `%C3` as `%c3`. */
    received(text: string): string;
}
const VALUE: HeaderText = { plain: /^[\x20-\x7e]*$/, received: text => text };
/** RFC 9110's `token`. */
const NAME: HeaderText = { plain: /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, received: text => text.toLowerCase() };

/** What `stored` encodes, or `undefined` when it is not the encoding of a text that needs one. */
function encodedText(stored: string, kind: HeaderText): string | undefined {
    if (!stored.includes("%")) return undefined;
    let text: string;
    try {
        text = decodeURIComponent(stored);
    } catch {
        return undefined;
    }
    if (kind.received(encode(text)) !== kind.received(stored)) return undefined;
    return needsEncoding(text, kind) ? text : undefined;
}

function needsEncoding(text: string, kind: HeaderText): boolean {
    return !kind.plain.test(text) || encodedText(text, kind) !== undefined;
}

export const toHeaderValue = (value: string): string => needsEncoding(value, VALUE) ? encode(value) : value;
export const fromHeaderValue = (stored: string): string => encodedText(stored, VALUE) ?? stored;
export const toHeaderName = (name: string): string => needsEncoding(name, NAME) ? encode(name) : name;
export const fromHeaderName = (stored: string): string => encodedText(stored, NAME) ?? stored;
