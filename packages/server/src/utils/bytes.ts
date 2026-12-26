/**
 * `bytea` on the wire: base64 text, both ways.
 *
 * What a door takes besides is what says without doubt which bytes are meant:
 * a `data:…;base64,` URL, as a browser reads a file, and
 * `{ type: "Buffer", data: [...] }`, a Node `Buffer` through `JSON.stringify`,
 * which is how reads served a `bytea` up to 0.43, so clients of then and
 * history entries of then hold it.
 */

const DATA_URL = /^data:[^,]*;base64,/i;
/** The two alphabets of RFC 4648; a text uses one of them. */
const BASE64 = /^(?:[A-Za-z0-9+/]*|[A-Za-z0-9_-]*)(={0,2})$/;

/**
 * What {@link bytesOf} reads, for the error that refuses anything else.
 *
 * @outsidePromise Between the server and its driver.
 */
export const BYTES_TAKEN = "base64 text (the standard or the URL-safe alphabet) or a `data:…;base64,` URL";

function bytesOfText(text: string): Buffer | undefined {
    // `openssl` and Postgres's own `encode` break the lines. A space is not
    // skipped: in a query string it is a `+` that was not encoded.
    const base64 = text.replace(DATA_URL, "").replace(/[\r\n]+/g, "");
    const padding = BASE64.exec(base64)?.[1];
    if (padding === undefined) return undefined;
    // Padding may be left out, not left short; one character holds no byte.
    if (padding !== "" ? base64.length % 4 !== 0 : base64.length % 4 === 1) return undefined;
    return Buffer.from(base64, "base64");
}

/** The bytes of a serialized `Buffer`, or `undefined` for anything else. */
function bytesOfSerializedBuffer(value: object): Buffer | undefined {
    if (!("type" in value) || value.type !== "Buffer" || !("data" in value) || !Array.isArray(value.data)) return undefined;
    const isByte = (item: unknown) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255;
    return value.data.every(isByte) ? Buffer.from(value.data) : undefined;
}

/**
 * The bytes a value sent for a `bytea` stands for, or `undefined` when it is
 * none of the spellings a door takes: the caller refuses it.
 *
 * @outsidePromise Between the server and its driver.
 */
export function bytesOf(value: unknown): Buffer | undefined {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === "string") return bytesOfText(value);
    if (typeof value !== "object" || value === null) return undefined;
    if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return Buffer.from(value);
    return bytesOfSerializedBuffer(value);
}

/**
 * A `bytea` as every door serves it: base64, padded, in the standard
 * alphabet. A value that is no bytes is returned as it came.
 *
 * @outsidePromise Between the server and its driver.
 */
export function base64Of(value: unknown): unknown {
    if (Buffer.isBuffer(value)) return value.toString("base64");
    if (!ArrayBuffer.isView(value)) return value;
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");
}
