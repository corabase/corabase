/**
 * The columns a caller may not read, taken out of what their SQL returned.
 *
 * Per-column read rules (`.access({ read })`, and `.private()`, which is
 * `read: []`) are not something Postgres can hold for one request role shared
 * by every user, so the SDK applies them to each row it serves
 * (`stripUnreadable`). SQL run as the caller (`DataDriver.sql`) returns rows
 * the SDK never walked — and `SELECT *` from a users table would hand over the
 * password hash.
 *
 * Postgres says where each result column came from: the row description
 * carries the table's oid and the column's number for every column that is a
 * plain reference to one, aliased or not, `RETURNING` included. A column whose
 * origin is a table column this caller cannot read (or the foreign key of a
 * to-one relation they cannot read) is dropped from every row, the way the API
 * drops it. So is a column the table does not declare, for the same reason:
 * the API serves none, and `SELECT *` returns every one.
 *
 * What it cannot see is a value computed from such a column — `md5(hash)`,
 * `hash || ''` — whose origin Postgres reports as none. That is the query
 * text's business, and the query text is the application's (see
 * `caller-sql.ts`).
 *
 * A driver that reports no origins at all (PGlite) has its result columns
 * matched by name instead. A name some table's rules refuse is dropped, though
 * it may be another table's column. A name some table only has and does not
 * declare is common (`created_at`, `metadata`), so it is dropped only when the
 * query names that table, as a column with an origin comes from a table the
 * query names, and no served table declares a readable column of that name.
 */
import { hasColumnAccessRules, restrictedKeys, type FieldViewer } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";

/** A result column as the driver describes it. */
export interface ResultField {
    name: string;
    /** The originating table's oid; 0 for a computed column. Absent when the driver does not say (PGlite). */
    tableID?: number;
    /** The originating column's number within it. */
    columnID?: number;
}

/** The columns of a result, from a pg `QueryResult` (or the last of several). */
export function fieldsOfResult(result: unknown): ResultField[] {
    const last = Array.isArray(result) ? result[result.length - 1] : result;
    if (typeof last !== "object" || last === null || !("fields" in last)) return [];
    const fields = (last as { fields: unknown }).fields;
    if (!Array.isArray(fields)) return [];
    return fields.flatMap((field: unknown) => {
        if (typeof field !== "object" || field === null || !("name" in field)) return [];
        const { name, tableID, columnID } = field as { name: unknown; tableID?: unknown; columnID?: unknown };
        return [{
            name: String(name),
            ...(typeof tableID === "number" ? { tableID } : {}),
            ...(typeof columnID === "number" ? { columnID } : {})
        }];
    });
}

type CatalogueRunner = (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

interface Relation {
    schema: string;
    name: string;
    /** `attnum` → `attname`. */
    columns: Map<number, string>;
}

/**
 * The relations result columns came from, by oid, read from the catalogue the
 * first time an oid is seen. An oid never changes meaning: a table that is
 * dropped and created again gets a new one, which is read when it appears.
 */
export class ColumnOrigins {
    private readonly relations = new Map<number, Relation | null>();

    async describe(oids: number[], run: CatalogueRunner): Promise<Map<number, Relation | null>> {
        const unseen = [...new Set(oids)].filter(oid => !this.relations.has(oid));
        if (unseen.length > 0) {
            const rows = await run(
                `SELECT c.oid::int AS oid, n.nspname AS schema, c.relname AS name, a.attnum::int AS attnum, a.attname AS column
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                 WHERE c.oid = ANY($1::oid[])`,
                [unseen]
            );
            for (const oid of unseen) this.relations.set(oid, null);
            for (const row of rows) {
                const oid = Number(row.oid);
                let relation = this.relations.get(oid);
                if (!relation) {
                    relation = { schema: String(row.schema), name: String(row.name), columns: new Map() };
                    this.relations.set(oid, relation);
                }
                relation.columns.set(Number(row.attnum), String(row.column));
            }
        }
        return new Map(oids.map(oid => [oid, this.relations.get(oid) ?? null]));
    }
}

/** A table as the catalogue names it: `schema.table`. */
const nameOf = (table: TableDescriptor): string => `${table.schema || "public"}.${table.table}`;

/** Whether the statement names the table `schema.table`, quoted or not. */
function names(query: string, table: string): boolean {
    const name = table.slice(table.indexOf(".") + 1).toLowerCase().replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    return new RegExp(`(?<![\\w$])${name}(?![\\w$])`, "u").test(query.toLowerCase());
}

/**
 * `rows` without the columns `viewer` may not read, by the origins `fields`
 * describe. The rows are changed in place and returned.
 */
export async function withoutUnreadableColumns(
    rows: Record<string, unknown>[],
    fields: ResultField[],
    viewer: FieldViewer,
    /** Every table the driver serves, as described: the rules are read off their columns and relations. */
    tables: readonly TableDescriptor[],
    origins: ColumnOrigins,
    run: CatalogueRunner,
    /** The columns each table has and does not declare, by `schema.table`: SQL names. */
    undeclared: ReadonlyMap<string, Iterable<string>> = new Map(),
    /** The statement the rows came from. */
    query = ""
): Promise<Record<string, unknown>[]> {
    const restricted = tables.filter(hasColumnAccessRules);
    if ((restricted.length === 0 && undeclared.size === 0) || rows.length === 0 || fields.length === 0) return rows;

    const refusedBy = new Map<string, Set<string>>();
    for (const table of restricted) {
        // `refused` holds the keys and the SQL names: the catalogue answers
        // with the SQL name, which is the one that matters here.
        const { refused } = restrictedKeys(table, viewer, "read");
        if (refused.size > 0) refusedBy.set(nameOf(table), refused);
    }
    if (refusedBy.size === 0 && undeclared.size === 0) return rows;
    const undeclaredIn = new Map([...undeclared].map(([table, columns]) => [table, new Set(columns)]));

    const drop = new Set<string>();
    if (fields.every(field => field.tableID === undefined)) {
        const everyRefused = new Set([...refusedBy.values()].flatMap(names => [...names]));
        const readable = new Set(tables.flatMap(table => table.columns
            .map(({ column }) => column)
            .filter(column => !refusedBy.get(nameOf(table))?.has(column))));
        for (const [table, columns] of undeclaredIn) {
            if (!names(query, table)) continue;
            for (const column of columns) if (!readable.has(column)) everyRefused.add(column);
        }
        for (const field of fields) if (everyRefused.has(field.name)) drop.add(field.name);
    } else {
        const fromTables = fields.filter(field => field.tableID && field.columnID);
        const relations = await origins.describe(fromTables.map(field => field.tableID!), run);
        // Of several result columns with one name, a row holds the last.
        const held = new Map(fields.map(field => [field.name, field]));
        for (const field of fromTables) {
            const relation = relations.get(field.tableID!);
            const column = relation?.columns.get(field.columnID!);
            if (!relation || !column) continue;
            const table = `${relation.schema}.${relation.name}`;
            if (refusedBy.get(table)?.has(column) || (held.get(field.name) === field && undeclaredIn.get(table)?.has(column))) {
                drop.add(field.name);
            }
        }
    }
    if (drop.size === 0) return rows;
    for (const row of rows) for (const name of drop) delete row[name];
    return rows;
}
