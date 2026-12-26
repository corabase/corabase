/**
 * How auth reads and writes a time, for whichever type the column has.
 *
 * The tables the framework creates hold `timestamptz`, whose text carries the
 * session's offset (`2026-12-22 20:00:00+01`). A table it did not create — a
 * users table a project adopted — may hold `timestamp`, whose text carries
 * none. Such a column holds UTC: that is what an ISO string written to it
 * stores, and how the data API groups one (`FetchService`). So:
 *
 * - read with {@link readInstant}, never `new Date(text)`, which takes a text
 *   without an offset for the Node process's own zone;
 * - write an ISO string as a bare parameter, never `NOW()` or a `Date`, which
 *   put the session's or the process's wall clock in such a column, and the
 *   database's own now with {@link nowFor};
 * - compare it with another time in SQL through {@link instantOf}, and with now
 *   through {@link isPast} and {@link isAhead}: `expires_at > NOW()` reads a
 *   `timestamp` in the session's zone.
 */
import { is, sql, type SQL } from "drizzle-orm";
import { customType, PgTimestampString, type AnyPgColumn } from "drizzle-orm/pg-core";

const TIME_WITHOUT_OFFSET = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/** A time as a driver returned it, as the instant it is. */
export function readInstant(value: unknown): Date {
    if (value instanceof Date) return value;
    if (typeof value === "number") return new Date(value);
    const text = String(value);
    return new Date(TIME_WITHOUT_OFFSET.test(text) ? `${text}+00` : text);
}

/** {@link readInstant}, for a column that may be empty. */
export function readOptionalInstant(value: unknown): Date | null {
    return value === null || value === undefined || value === "" ? null : readInstant(value);
}

/**
 * A `timestamp with time zone` column of auth's own tables, read with
 * {@link readInstant}. Drizzle's `timestamp({ withTimezone: true })` reads a
 * text without an offset in the process's zone.
 */
export const instant = customType<{ data: Date; driverData: string }>({
    dataType: () => "timestamp with time zone",
    toDriver: (value) => value.toISOString(),
    fromDriver: readInstant
});

/**
 * A time as a column of a project's own table takes it. The registry builds
 * those with their times as text, which drizzle hands to the driver as given —
 * and node-postgres spells a `Date` in the process's zone.
 */
export function instantFor<T>(column: AnyPgColumn | undefined, value: T): T | string {
    return value instanceof Date && is(column, PgTimestampString) ? value.toISOString() : value;
}

/** A column's time as a `timestamptz` in SQL: a `timestamp` taken as UTC, whatever the session's zone. */
export function instantOf(time: SQL | AnyPgColumn): SQL {
    return sql`to_timestamp(EXTRACT(EPOCH FROM ${time}))`;
}

/**
 * The database's now, to the millisecond, as `column` takes it. For a time that
 * is compared with one another server wrote: their clocks differ, the
 * database's is one.
 *
 * The column is asked for its type, since what drizzle calls it is not always
 * what the database has. A `timestamp` is assigned a `timestamptz` in the
 * session's zone, so that is the zone its UTC reading is put in.
 */
export function nowFor(column: AnyPgColumn): SQL {
    const now = sql`date_trunc('milliseconds', clock_timestamp())`;
    return sql`(CASE WHEN pg_typeof((SELECT ${column} FROM ${column.table} WHERE FALSE)) = 'timestamp'::regtype
        THEN (${now} AT TIME ZONE 'UTC')::timestamptz ELSE ${now} END)`;
}

/** SQL for how many milliseconds ago a time was, on the database's clock. */
export function millisecondsSince(time: SQL | AnyPgColumn): SQL<number | null> {
    return sql<number | null>`(EXTRACT(EPOCH FROM clock_timestamp() - ${instantOf(time)}) * 1000)::float8`;
}

/** SQL for "this time has passed", on the database's clock. */
export function isPast(time: SQL | AnyPgColumn): SQL {
    return sql`${instantOf(time)} < NOW()`;
}

/** SQL for "this time is still to come", on the database's clock. */
export function isAhead(time: SQL | AnyPgColumn): SQL {
    return sql`${instantOf(time)} > NOW()`;
}
