/**
 * Reading a content type somebody else wrote.
 *
 * What an uploader declares is stored as it came, and is later compared with
 * allow-lists and sent back as a header. A comparison that looks at the start
 * of the text and a browser that reads all of it disagree:
 * `image/png,text/html` starts with `image/` and is rendered as a page, since a
 * browser takes the last type of a comma-separated `Content-Type`. So nothing
 * compares or sends the stored text, only what is read from it here.
 *
 * @module
 */

/** One `type/subtype` in the characters RFC 6838 gives a registered name. No comma, no space. */
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** A `charset` parameter that ends where the next one starts, or the value does. */
const CHARSET = /;\s*charset\s*=\s*(?:"([a-z0-9_.:-]+)"|([a-z0-9_.:-]+))\s*(?:;|$)/i;

/** The single type a content type names, in lower case and without parameters; `undefined` when it is not exactly one. */
export function mimeTypeOf(contentType: string | undefined): string | undefined {
    const base = (contentType ?? "").split(";")[0].trim().toLowerCase();
    return MIME_TYPE.test(base) ? base : undefined;
}

/** The charset a content type declares, in lower case. */
export function charsetOf(contentType: string): string | undefined {
    const match = CHARSET.exec(contentType);
    return (match?.[1] ?? match?.[2])?.toLowerCase();
}
