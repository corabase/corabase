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
 * What it cannot see is a value Postgres reports no origin for, or another one:
 * an expression over the column (`md5(hash)`, a cast), a whole row
 * (`SELECT u FROM users u`, `to_jsonb(u)`), a `UNION`, the merged column of a
 * `FULL JOIN … USING (hash)`, what a view or a function returns, and a
 * partition or an inheriting child read by its own name, which is a table no
 * declaration speaks of. (An RPC says what its function returns, `rowsOf`, and
 * a declared table's rows are held to it.) That is the query text's business, and the query text is
 * the application's (see `caller-sql.ts`).
 *
 * The columns served are an allow list: a column added to the table while the
 * server runs is on it only once the server has read the table again and found
 * it declared.
 *
 * PGlite reports no origins, so its result columns are matched by name. A name
 * some table's rules refuse is dropped, though it may be another table's
 * column. A name some table only has and does not declare is common
 * (`created_at`, `metadata`), so it is dropped only when the query names that
 * table, as a column with an origin comes from a table the query names, and no
 * served table declares a readable column of that name.
 */
import { columnByKey, hasColumnAccessRules, restrictedKeys, type FieldViewer } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { schemaOfTable } from "../schema/catalogue-schema";
import { tableSearchColumnNames } from "../schema/search-column";
import { undeclaredColumnsOf } from "../schema/undeclared-columns";
import type { RuntimeTable } from "../model/runtime-table";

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
 * first time an oid or a column of one is seen. An oid never changes meaning:
 * a table that is dropped and created again gets a new one, which is read when
 * it appears. A name does: {@link clear} forgets them, when the database's
 * tables changed.
 */
export class ColumnOrigins {
    private relations = new Map<number, Relation>();

    /** The relations `fields` come from. One that is not in the answer, or lacks the column, is not in the catalogue. */
    async describe(fields: readonly ResultField[], run: CatalogueRunner): Promise<ReadonlyMap<number, Relation>> {
        // A read that a `clear` overtakes fills the map that was let go.
        const relations = this.relations;
        const unseen = new Set(fields.flatMap(({ tableID, columnID }) =>
            tableID && columnID && !relations.get(tableID)?.columns.has(columnID) ? [tableID] : []));
        if (unseen.size > 0) {
            const rows = await run(
                `SELECT c.oid::int8 AS oid, n.nspname AS schema, c.relname AS name, a.attnum::int AS attnum, a.attname AS column
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                 WHERE c.oid = ANY($1::oid[])`,
                [[...unseen]]
            );
            const read = new Map<number, Relation>();
            for (const row of rows) {
                const oid = Number(row.oid);
                const relation = read.get(oid) ?? { schema: String(row.schema), name: String(row.name), columns: new Map() };
                relation.columns.set(Number(row.attnum), String(row.column));
                read.set(oid, relation);
            }
            for (const [oid, relation] of read) relations.set(oid, relation);
        }
        return relations;
    }

    clear(): void {
        this.relations = new Map();
    }
}

/** A table of this database, as the columns of a caller's SQL are judged by it. */
export interface CallerSqlTable {
    /** `schema.table`, as the catalogue names it. */
    name: string;
    descriptor: TableDescriptor;
    /** The SQL names of the columns the API may serve; what each caller may read of them is the rules'. */
    declared: ReadonlySet<string>;
    /** The SQL names of the ones the table was read with and does not declare. */
    undeclared: ReadonlySet<string>;
}

const judged = new WeakMap<RuntimeTable, CallerSqlTable>();

/**
 * `table` for {@link withoutUnreadableColumns}. A table that is declared and not
 * served is judged too: SQL reaches it all the same.
 */
export function callerSqlTable(table: RuntimeTable, defaultSchema: string): CallerSqlTable {
    const known = judged.get(table);
    if (known) return known;
    const { descriptor, pg } = table;
    const schema = schemaOfTable(descriptor, defaultSchema);
    // The registry finds a table by its bare name, so one that is not served
    // for its name's sake holds the table of another schema.
    const own = pg && (getTableConfig(pg).schema ?? "public") === schema ? pg : undefined;
    const undeclared = new Set(own ? undeclaredColumnsOf(own).values() : []);
    const made: CallerSqlTable = {
        name: `${schema}.${descriptor.table}`,
        descriptor,
        // Every column the database has, for a table that is read from it.
        declared: new Set([
            ...descriptor.columns.map(({ column }) => column),
            ...tableSearchColumnNames(descriptor),
            ...own ? Object.values(getTableColumns(own)).map(({ name }) => name).filter(name => !undeclared.has(name)) : []
        ]),
        undeclared
    };
    judged.set(table, made);
    return made;
}

/**
 * The SQL names `viewer` may not read on the table. `restrictedKeys` answers in
 * the names of a request, where another column's key wins over a SQL name; a
 * result of SQL has the SQL name, so each column is judged by its own key.
 */
function refusedSqlNames(descriptor: TableDescriptor, viewer: FieldViewer): Set<string> {
    const { refused } = restrictedKeys(descriptor, viewer, "read");
    // What an auth table refuses whatever it declares: its secrets, in both spellings.
    const secrets = descriptor.auth === undefined
        ? undefined
        : restrictedKeys({ ...descriptor, columns: [], relations: [] }, viewer, "read").refused;
    const names = new Set([...refused].filter(name =>
        columnByKey(descriptor, name) === undefined || secrets?.has(name)));
    for (const { key, column } of descriptor.columns) {
        if (refused.has(key)) names.add(column);
    }
    return names;
}

/**
 * `rows` of `table` as `GET /api/data` serves them to `viewer`: without the
 * columns it does not serve (a search block's generated ones with them), and a
 * vector as its numbers, which the driver reads as text. Changed in place and returned.
 */
export function withServedColumnsOnly(rows: Record<string, unknown>[], { descriptor, declared }: CallerSqlTable, viewer: FieldViewer): Record<string, unknown>[] {
    const refused = refusedSqlNames(descriptor, viewer);
    for (const name of tableSearchColumnNames(descriptor)) refused.add(name);
    const vectors = descriptor.columns.filter(({ type }) => type.kind === "vector").map(({ column }) => column);
    for (const row of rows) {
        for (const name of Object.keys(row)) if (refused.has(name) || !declared.has(name)) delete row[name];
        for (const name of vectors) {
            const text = row[name];
            if (typeof text === "string") row[name] = JSON.parse(text);
        }
    }
    return rows;
}

/** Whether the statement names the table `schema.table`, quoted or not. Not one reached through a view or a function. */
export function names(query: string, table: string): boolean {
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
    /** Every table of this database the schema declares. */
    tables: readonly CallerSqlTable[],
    origins: ColumnOrigins,
    run: CatalogueRunner,
    /** The statement the rows came from. */
    query = ""
): Promise<Record<string, unknown>[]> {
    if (tables.length === 0 || rows.length === 0 || fields.length === 0) return rows;

    const refusedBy = new Map<string, Set<string>>();
    for (const { name, descriptor } of tables) {
        if (!hasColumnAccessRules(descriptor)) continue;
        const refused = refusedSqlNames(descriptor, viewer);
        if (refused.size > 0) refusedBy.set(name, refused);
    }

    const drop = new Set<string>();
    if (fields.every(field => field.tableID === undefined)) {
        const everyRefused = new Set([...refusedBy.values()].flatMap(names => [...names]));
        const readable = new Set(tables.flatMap(({ name, declared }) =>
            [...declared].filter(column => !refusedBy.get(name)?.has(column))));
        for (const { name, undeclared } of tables) {
            if (undeclared.size === 0 || !names(query, name)) continue;
            for (const column of undeclared) if (!readable.has(column)) everyRefused.add(column);
        }
        for (const field of fields) if (everyRefused.has(field.name)) drop.add(field.name);
    } else {
        // A system column (`ctid`, `xmin`) has a negative number and no rule.
        const fromTables = fields.filter(field => field.tableID && field.columnID && field.columnID > 0);
        const relations = await origins.describe(fromTables, run);
        const declaredIn = new Map(tables.map(({ name, declared }) => [name, declared]));
        // Of several result columns with one name, a row holds the last.
        const held = new Map(fields.map(field => [field.name, field]));
        for (const field of fromTables) {
            const relation = relations.get(field.tableID!);
            const column = relation?.columns.get(field.columnID!);
            const table = relation && `${relation.schema}.${relation.name}`;
            const declared = table === undefined ? undefined : declaredIn.get(table);
            // A table this schema does not declare has no rules here. One the
            // catalogue does not have cannot be told from one that has.
            if (relation && !declared) continue;
            if ((table !== undefined && column !== undefined && refusedBy.get(table)?.has(column))
                || (held.get(field.name) === field && (column === undefined || !declared?.has(column)))) {
                drop.add(field.name);
            }
        }
    }
    if (drop.size === 0) return rows;
    for (const row of rows) for (const name of drop) delete row[name];
    return rows;
}
