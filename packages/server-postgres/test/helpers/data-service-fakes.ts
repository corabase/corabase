import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

/**
 * Helpers for `dataService.test.ts` and `dataService.relations.test.ts`.
 *
 * Those suites stub the registry's `getPgTable` and hand the services real
 * drizzle tables (`pgTable(...)`), so the stub answers with what the
 * production registry answers with: a `PgTable` found by its SQL name.
 */

/** A `getPgTable` stand-in answering with the given tables, looked up by SQL name. */
export function pgTablesByName(...tables: PgTable[]): (tableName: string) => PgTable | undefined {
    const byName = new Map(tables.map(table => [getTableName(table), table]));
    return tableName => byName.get(tableName);
}

/** The SQL name of a table a builder call (`db.insert(t)`, `db.update(t)`, `db.delete(t)`) addressed. */
export function addressedTableName(table: unknown): string | undefined {
    return is(table, PgTable) ? getTableName(table) : undefined;
}
