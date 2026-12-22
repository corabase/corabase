/**
 * The tables a whole-store sweep does not read as served tables: junctions,
 * tables no `defineTable` declares, and Corabase's own — the driver's
 * `scanOtherTables`. Read from the catalogue, so a table nobody thought of is
 * read as well, and one that cannot be read is named.
 */
import { sql, type SQL } from "drizzle-orm";
import { getTableConfig, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
import type { OtherTablesScan, OtherTablesScanned } from "@corabase/types";
import { sqlRows } from "@corabase/common";

import type { DrizzleClient } from "../interfaces";

/** One table of the database, as the catalogue has it. */
interface StoredTable {
    schema: string;
    name: string;
    /** The columns whose values may hold text, in table order. */
    columns: string[];
    /** Row-level security applies to this connection here. */
    filtered: boolean;
}

/** A table, by schema and SQL name. */
export interface TableName {
    schema: string;
    name: string;
}

/** Row history's table: what {@link OtherTablesScan.exceptHistory} leaves out. */
const HISTORY_TABLE: TableName = { schema: "cora", name: "entity_history" };

/**
 * A cron run's record: what a job answered and logged. The orphan sweep is a
 * cron job whose record names the files it could not delete, and a name in a
 * log keeps no file in use.
 */
const RUN_RECORDS: TableName = { schema: "cora", name: "cron_logs" };

/** Why a table under row-level security counts as unread. */
export const FILTERED_REASON =
    "row-level security applies to the server's own database connection here, so rows may be hidden from it";

/**
 * Every ordinary table, foreign table and stored view of the database that is
 * not one of `except`, not Postgres's, not an extension's, and not another
 * session's temporary one. A partition is read by itself, unless the table it
 * is part of is one of `except`.
 *
 * Supabase's `storage` tables are left out: they list the files there are, not
 * the ones in use.
 */
async function storedTables(db: DrizzleClient, except: readonly TableName[]): Promise<StoredTable[]> {
    const result = await db.execute(sql`
        SELECT n.nspname AS schema, c.relname AS name, row_security_active(c.oid) AS filtered,
               ARRAY(
                   SELECT a.attname::text
                   FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_type item ON item.oid = t.typelem AND t.typcategory = 'A'
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                     AND coalesce(item.typcategory, t.typcategory) NOT IN ('N', 'B', 'D', 'T', 'I', 'G', 'V')
                     AND coalesce(item.typname, t.typname) NOT IN ('bytea', 'tsvector', 'vector', 'halfvec', 'sparsevec')
                   ORDER BY a.attnum
               ) AS columns
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_class root ON root.oid = pg_partition_root(c.oid)
        WHERE c.relkind IN ('r', 'm', 'f') AND c.relpersistence <> 't'
          AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
          AND NOT EXISTS (
              SELECT 1 FROM pg_depend d
              WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
          )
          AND NOT (n.nspname = 'storage' AND pg_get_userbyid(c.relowner) = 'supabase_storage_admin')
          AND NOT EXISTS (
              SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(except)}::jsonb) AS e(schema text, name text)
              WHERE e.schema = n.nspname AND e.name IN (c.relname, root.relname)
          )
        ORDER BY 1, 2
    `);
    return sqlRows<{ schema: string; name: string; columns: string[]; filtered: boolean }>(result);
}

/**
 * Throws when row-level security applies to this connection on `table`: what a
 * sweep reads would then leave out the rows it does not say it left out.
 */
export async function assertEveryRowVisible(db: DrizzleClient, table: PgTable): Promise<void> {
    const { schema = "public", name } = getTableConfig(table);
    const [row] = sqlRows<{ filtered: boolean }>(await db.execute(sql`
        SELECT row_security_active(c.oid) AS filtered
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ${schema} AND c.relname = ${name}
    `));
    if (row?.filtered) throw new Error(`${FILTERED_REASON}.`);
}

/** A row's key as Postgres writes it, a part per column. */
export const keyTexts = (keys: readonly AnyPgColumn[]): SQL<string[]> =>
    sql<string[]>`json_build_array(${sql.join(keys.map(key => sql`${key}::text`), sql`, `)})`;

/** What a page's reader threw: the scan's own end, not a table it could not read. */
class VisitFailed extends Error {
    constructor(readonly thrown: unknown) { super("The scan's reader threw."); }
}

/**
 * Hand every row of one table to `visit`, a page at a time, from one cursor: a
 * table without a key has nothing to page by, and a cursor reads the rows as
 * they stood when it opened, wherever an update moves them meanwhile.
 */
async function readTable(db: DrizzleClient, table: StoredTable, pageSize: number, visit: (rows: unknown[][]) => Promise<void>): Promise<void> {
    if (table.columns.length === 0) return;
    // As JSON: text arrives as it is stored, inside an array or a composite too.
    const values = sql.join(table.columns.map((column, i) => sql`to_json(${sql.identifier(column)}) AS ${sql.identifier(`v${i}`)}`), sql`, `);
    await db.transaction(async tx => {
        await tx.execute(sql`
            DECLARE cora_stored_rows NO SCROLL CURSOR FOR
            SELECT ${values} FROM ${sql.identifier(table.schema)}.${sql.identifier(table.name)}
        `);
        for (;;) {
            const rows = sqlRows<Record<string, unknown>>(await tx.execute(sql`FETCH FORWARD ${sql.raw(String(pageSize))} FROM cora_stored_rows`));
            if (rows.length > 0) {
                try {
                    await visit(rows.map(row => Object.values(row)));
                } catch (error: unknown) {
                    throw new VisitFailed(error);
                }
            }
            if (rows.length < pageSize) return;
        }
    });
}

/** The driver's `scanOtherTables`: see `DataDriver.scanOtherTables`. */
export async function scanOtherTables(
    db: DrizzleClient,
    except: readonly TableName[],
    options: Pick<OtherTablesScan, "exceptHistory" | "pageSize" | "visit">
): Promise<OtherTablesScanned> {
    const pageSize = Math.max(1, Math.floor(options.pageSize ?? 500));
    const left = [...except, RUN_RECORDS, ...(options.exceptHistory ? [HISTORY_TABLE] : [])];
    const result: OtherTablesScanned = { scanned: [], unscanned: [] };
    for (const table of await storedTables(db, left)) {
        const name = `${table.schema}.${table.name}`;
        if (table.filtered) {
            result.unscanned.push({ table: name, reason: FILTERED_REASON });
            continue;
        }
        try {
            await readTable(db, table, pageSize, rows => options.visit(name, rows));
            result.scanned.push(name);
        } catch (error: unknown) {
            if (error instanceof VisitFailed) throw error.thrown;
            const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
            result.unscanned.push({ table: name, reason: cause instanceof Error ? cause.message : String(cause) });
        }
    }
    return result;
}
