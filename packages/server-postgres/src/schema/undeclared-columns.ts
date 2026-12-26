/**
 * The columns a database has and the table definition does not declare.
 *
 * A declared table's drizzle table is read back from the catalogue
 * (`catalogue-schema.ts`), and it carries the declared columns: what a query
 * can name and a row can hold. The rest is noted here, beside it, for the few
 * places that work on the stored row and not on the served one: a write that
 * names one (`strictWrites: false`, a hook's own value), auth's reads of the
 * users table, and the scan for files that rows name.
 */
import type { PgTable } from "drizzle-orm/pg-core";

interface Undeclared {
    /** The table with every column the database has. */
    stored: PgTable;
    /** For the users table: the declared columns and the ones auth makes. */
    auth?: PgTable;
    /** Row key → SQL name. */
    columns: ReadonlyMap<string, string>;
}

const undeclared = new WeakMap<object, Undeclared>();
const NONE: ReadonlyMap<string, string> = new Map();

/** Note what `served` leaves out of the table the database has. */
export function noteUndeclaredColumns(served: PgTable, entry: Undeclared): void {
    for (const table of [served, entry.stored, entry.auth]) if (table) undeclared.set(table, entry);
}

/** `table` with every column the database has. Never what an answer is built from. */
export function storedTableOf(table: PgTable): PgTable {
    return undeclared.get(table)?.stored ?? table;
}

/** The users table as auth reads and writes it. */
export function authTableOf(table: PgTable): PgTable {
    return undeclared.get(table)?.auth ?? table;
}

/**
 * The table to write `rows` to: the stored one if a row names a column the
 * definition does not declare. Otherwise the served one, because an INSERT
 * lists every column of its table, and one the definition no longer declares
 * may be dropped while this process runs.
 */
export function tableToWrite(table: PgTable, rows: readonly object[]): PgTable {
    const { columns, stored } = undeclared.get(table) ?? {};
    return stored && columns && rows.some(row => Object.keys(row).some(key => columns.has(key))) ? stored : table;
}

/**
 * The columns of `table` its definition does not declare, row key → SQL name.
 *
 * One that a relation joins on is in the served table all the same, or the
 * relation could not be read; it is on no row and no request can name it.
 */
export function undeclaredColumnsOf(table: PgTable | undefined): ReadonlyMap<string, string> {
    return (table && undeclared.get(table)?.columns) ?? NONE;
}

/** What a boot says about the columns a table holds and does not declare. */
export function describeUndeclaredColumns(
    { slug, table, columns, view }: { slug: string; table: string; columns: readonly string[]; view: boolean }
): string {
    const said = `"${table}" has ${columns.map(column => `"${column}"`).join(", ")}, which "${slug}" does not declare, ` +
        "so the API does not serve " + (columns.length > 1 ? "them. " : "it. ") + DECLARE_TO_SERVE;
    return view
        ? `${said} Otherwise leave it out of the view's query.`
        : `${said} To delete it and its data, run \`cora db push\` (it asks first), or on a running backend ` +
            `\`cora schema reconcile ${columns.map(column => `--drop ${slug}.${column}`).join(" ")}\`.`;
}

/** How to have such a column served. */
export const DECLARE_TO_SERVE =
    "To serve a column, declare it, with `.private()` or `.access()` if not everyone who reads the table may see it.";
