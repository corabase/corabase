import { ApiError, base64Of } from "@corabase/server";
import { parsePgArrayLiteral } from "./pg-array-null-patch";

/**
 * The rows a query answered with, whatever shape the driver handed them in.
 *
 * node-postgres answers one result for one statement, and an array of results
 * — one per statement — for a string holding several (`SELECT 1; SELECT 2`).
 * Reading `.rows` off that array gave `undefined`, and the caller got no rows
 * at all for a script that ended in a SELECT. The last statement's rows are
 * the script's answer, as in psql.
 */
export function rowsOfResult(result: unknown): Record<string, unknown>[] {
    const last = Array.isArray(result) ? result[result.length - 1] : result;
    if (typeof last !== "object" || last === null || !("rows" in last)) return [];
    const rows = (last as { rows: unknown }).rows;
    return Array.isArray(rows) ? rows as Record<string, unknown>[] : [];
}

/** A day or an instant as Postgres spells it under a `DateStyle` of `German`, `SQL` or `Postgres`. */
const DISPLAY_TEXT = /^(?:\d\d([./-])\d\d\1\d{4,6}\b|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )/;

/**
 * `value`, unless it is a date spelled for people. `03/02/2026` names two days,
 * and which one is known only to the session that wrote it: refused, where a
 * guess would be served, or stored by whoever sends it back. Every connection
 * is told to spell dates otherwise (`VALUE_FORMATS`), so this is one that SQL
 * of the application's own has told something else since.
 */
export function certainDate(value: unknown): unknown {
    if (typeof value !== "string" || !DISPLAY_TEXT.test(value)) return value;
    throw ApiError.internal(
        "The database answered with a date spelled for display, which cannot be read with certainty. " +
        "Something set DateStyle on this connection after it was opened: a `SET DateStyle` in a function, a hook or a script. " +
        "Remove it, or use `SET LOCAL` in a transaction of its own."
    );
}

/** `timestamptz`'s type oid. */
const TIMESTAMPTZ_OID = 1184;

/**
 * An instant as `GET /api/data` returns one: RFC 3339, in UTC
 * (`2026-11-18T10:52:23.500Z`). Postgres's own text (`2026-11-18 10:52:23.5+00`)
 * is not something every browser's `Date` parses, and `Date` reads a year
 * below 100 in it as one of ours. A value RFC 3339 cannot spell — `infinity`,
 * a year before 1 or after 9999 — is returned as it came, which is also a
 * spelling Postgres reads back.
 */
export function rfc3339Instant(value: unknown): unknown {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? value : value.toISOString();
    if (typeof value !== "string") return value;
    certainDate(value);
    const date = instantOfText(value.trim());
    if (Number.isNaN(date.getTime())) return value;
    const iso = date.toISOString();
    return /^\d/.test(iso) && !iso.startsWith("0000") ? iso : value;
}

/** Postgres's text of a `timestamptz`: any year, `BC`, an offset to the second as zones had before 1900. */
const PG_INSTANT = /^(\d{4,6})(-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)([+-])(\d\d):?(\d\d)?:?(\d\d)?( BC)?$/;

function instantOfText(text: string): Date {
    const parts = PG_INSTANT.exec(text);
    if (!parts) return new Date(text.replace(" ", "T"));
    const [, digits, day, time, sign, hours, minutes = "0", seconds = "0", bc] = parts;
    const year = bc ? 1 - Number(digits) : Number(digits);
    // The year with a sign and six digits: `Date` reads any other as a guess.
    const utc = Date.parse(`${year < 0 ? "-" : "+"}${String(Math.abs(year)).padStart(6, "0")}${day}T${time}Z`);
    const offset = (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
    return new Date(sign === "-" ? utc + offset : utc - offset);
}

/** `bigint`'s type oid. */
const INT8_OID = 20;

/**
 * A `bigint` as `GET /api/data` returns one: a number when it fits a safe
 * integer, else the digits as they came, so no digit is lost.
 */
export function int8AsNumber(value: unknown): unknown {
    if (typeof value !== "string" || !/^-?\d+$/.test(value)) return value;
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value;
}

/** `numeric`'s type oid. */
const NUMERIC_OID = 1700;

/**
 * A `numeric` as `GET /api/data` returns one: the nearest double. `NaN`, and
 * a value past the range of a double, become a number JSON writes as `null`.
 */
function numericAsNumber(value: unknown): unknown {
    return typeof value === "string" ? Number(value) : value;
}

/** Each item of an array, which arrives parsed or as Postgres's literal, through `item`. */
function arrayOf(item: (value: unknown) => unknown): (value: unknown) => unknown {
    const each = (value: unknown): unknown => Array.isArray(value) ? value.map(each) : item(value);
    return value => each(typeof value === "string" ? parsePgArrayLiteral(value) : value);
}

/** What {@link withInstantsAsRfc3339} converts besides, for a result served as JSON: by type oid. */
const API_VALUE_CONVERTERS: ReadonlyMap<unknown, (value: unknown) => unknown> = new Map([
    [NUMERIC_OID, numericAsNumber],
    // `numeric[]`, `bigint[]` and `timestamptz[]`.
    [1231, arrayOf(numericAsNumber)],
    [1016, arrayOf(int8AsNumber)],
    [1185, arrayOf(rfc3339Instant)],
    // `date[]`, `timestamp[]` and `interval[]`: arrays, not their literal.
    [1182, arrayOf(certainDate)],
    [1115, arrayOf(certainDate)],
    [1187, arrayOf(value => value)],
    // `date` and `timestamp`.
    [1082, certainDate],
    [1114, certainDate],
    // `bytea` and `bytea[]`.
    [17, base64Of],
    [1001, arrayOf(base64Of)]
]);

/**
 * The rows of a caller-SQL result with values spelled as `/api/data` spells
 * them: every `timestamptz` column RFC 3339 (see {@link rfc3339Instant}),
 * every `bigint` a number when it fits (see {@link int8AsNumber}). Read from
 * the result's field types, so a column named anything, computed or aliased,
 * is covered. `apiValues`: see `CallerSqlOptions.apiValues`.
 */
export function withInstantsAsRfc3339(result: unknown, rows: Record<string, unknown>[], apiValues = false): Record<string, unknown>[] {
    const last = Array.isArray(result) ? result[result.length - 1] : result;
    const fields = typeof last === "object" && last !== null && "fields" in last ? (last as { fields: unknown }).fields : undefined;
    if (!Array.isArray(fields)) return rows;
    const convert = new Map<string, (value: unknown) => unknown>();
    for (const field of fields) {
        if (typeof field !== "object" || field === null || !("name" in field) || !("dataTypeID" in field)) continue;
        const oid = (field as { dataTypeID: unknown }).dataTypeID;
        const name = String((field as { name: unknown }).name);
        if (oid === TIMESTAMPTZ_OID) convert.set(name, rfc3339Instant);
        else if (oid === INT8_OID) convert.set(name, int8AsNumber);
        else if (apiValues) {
            const converter = API_VALUE_CONVERTERS.get(oid);
            if (converter) convert.set(name, converter);
        }
    }
    if (convert.size === 0) return rows;
    return rows.map(row => {
        const out = { ...row };
        for (const [name, fn] of convert) if (name in out) out[name] = fn(out[name]);
        return out;
    });
}
