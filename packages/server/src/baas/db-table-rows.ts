import { ApiError } from "../api/errors";
import type { CatalogColumn, RelationKind, RowColumn } from "./db-table-catalog";
import { relationRef } from "./db-table-catalog";
import { isRecord, quoteIdent } from "./db-sql-guards";

/**
 * SQL for the Studio row browser, built from a relation's catalog columns.
 *
 * Every value travels as text and is cast to the column's own type, and every
 * value is read back as `::text`. The cast leaves the type's modifier out:
 * `CAST('abcdefgh' AS varchar(5))` is `abcde` without an error, so a value
 * written would be cut and a key sent would name another row. A write that the
 * column could only hold changed is refused ({@link buildFitCheck}).
 * That is how a database tool edits a row without losing anything: a
 * `bigint` past 2^53, a `numeric(30,10)`, a `timestamptz` with its offset and
 * a `bytea` all round-trip through the same text Postgres prints. Column
 * names come only from the catalog; a name the catalog does not list is
 * refused, so no identifier is ever taken from the request.
 */

export const ROW_FILTER_OPERATORS = [
    "eq", "neq", "lt", "lte", "gt", "gte", "like", "ilike", "in", "is_null", "not_null"
] as const;
export type RowFilterOperator = typeof ROW_FILTER_OPERATORS[number];

export interface RowFilter {
    column: string;
    op: RowFilterOperator;
    /** Text for comparisons, a list for `in`, absent for the null tests. */
    value?: string | string[];
}

export interface RowsQueryInput {
    schema: string;
    table: string;
    columns: readonly RowColumn[];
    kind: RelationKind;
    filters: readonly RowFilter[];
    orderBy?: string;
    direction?: "asc" | "desc";
    limit: number;
    offset: number;
    /**
     * The pages are read one after another to the end, so they need an order
     * even when none was asked for. A single page does without: sorting a
     * table that has no key means reading all of it.
     */
    everyPage?: boolean;
}

export interface BuiltQuery {
    sql: string;
    params: unknown[];
}

export const MAX_PAGE_SIZE = 1000;
export const EXACT_COUNT_LIMIT = 50_000;
export const MAX_WRITE_ROWS = 1000;

/**
 * A column compared as text rather than cast to its own type: arrays and
 * types with no ordering or equality worth trusting from a filter box
 * (`json`, `xml`, geometric types, …).
 */
function comparesAsText(column: CatalogColumn): boolean {
    if (column.category === "A") return true;
    if (column.category === "G" || column.category === "X") return true;
    return column.udt === "json" || column.udt === "xml";
}

function columnByName<C extends CatalogColumn>(columns: readonly C[], name: unknown, label: string): C {
    const column = typeof name === "string" ? columns.find(candidate => candidate.name === name) : undefined;
    if (!column) {
        throw ApiError.badRequest(`${label} "${String(name ?? "")}" is not a column of this table.`, "INVALID_INPUT");
    }
    return column;
}

/** The columns read back, each as the text Postgres prints for it. */
export function selectList(columns: readonly CatalogColumn[]): string {
    return columns.map(column => `${quoteIdent(column.name)}::text AS ${quoteIdent(column.name)}`).join(", ");
}

/** Reads `filters` off a request: a JSON array of `{ column, op, value }`. */
export function parseRowFilters(raw: unknown, columns: readonly CatalogColumn[]): RowFilter[] {
    if (raw === undefined || raw === null || raw === "") return [];
    let parsed: unknown = raw;
    if (typeof raw === "string") {
        try {
            parsed = JSON.parse(raw);
        } catch {
            throw ApiError.badRequest("`filters` must be a JSON array of { column, op, value }.", "INVALID_INPUT");
        }
    }
    if (!Array.isArray(parsed)) {
        throw ApiError.badRequest("`filters` must be a JSON array of { column, op, value }.", "INVALID_INPUT");
    }
    return parsed.map((entry, index) => {
        if (!isRecord(entry)) throw ApiError.badRequest(`filters[${index}] must be an object.`, "INVALID_INPUT");
        const column = columnByName(columns, entry.column, `filters[${index}].column`).name;
        const op = ROW_FILTER_OPERATORS.find(candidate => candidate === entry.op);
        if (!op) {
            throw ApiError.badRequest(
                `filters[${index}].op must be one of ${ROW_FILTER_OPERATORS.join(", ")}.`,
                "INVALID_INPUT"
            );
        }
        if (op === "is_null" || op === "not_null") return { column, op };
        if (op === "in") {
            if (!Array.isArray(entry.value) || entry.value.length === 0) {
                throw ApiError.badRequest(`filters[${index}].value must be a non-empty list for "in".`, "INVALID_INPUT");
            }
            return { column, op, value: entry.value.map(item => String(item)) };
        }
        if (entry.value === undefined || entry.value === null) {
            throw ApiError.badRequest(`filters[${index}].value is required for "${op}".`, "INVALID_INPUT");
        }
        return { column, op, value: String(entry.value) };
    });
}

const COMPARATORS: Record<"eq" | "neq" | "lt" | "lte" | "gt" | "gte", string> = {
    eq: "=",
    neq: "<>",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">="
};

export function buildWhere(
    filters: readonly RowFilter[],
    columns: readonly RowColumn[],
    params: unknown[]
): string {
    const clauses = filters.map(filter => {
        const column = columnByName(columns, filter.column, "Filter column");
        const ident = quoteIdent(column.name);
        const asText = comparesAsText(column);
        const next = (value: unknown) => {
            params.push(value);
            return `$${params.length}`;
        };
        switch (filter.op) {
            case "is_null":
                return `${ident} IS NULL`;
            case "not_null":
                return `${ident} IS NOT NULL`;
            case "like":
                return `${ident}::text LIKE ${next(filter.value)}`;
            case "ilike":
                return `${ident}::text ILIKE ${next(filter.value)}`;
            case "in": {
                const values = Array.isArray(filter.value) ? filter.value : [String(filter.value ?? "")];
                const placeholder = next(values);
                return asText
                    ? `${ident}::text = ANY(CAST(${placeholder} AS text[]))`
                    : `${ident} = ANY(CAST(CAST(${placeholder} AS text[]) AS ${column.compareAs}[]))`;
            }
            default: {
                const operator = COMPARATORS[filter.op];
                const placeholder = next(filter.value);
                return asText
                    ? `${ident}::text ${operator} ${placeholder}`
                    : `${ident} ${operator} CAST(${placeholder} AS ${column.compareAs})`;
            }
        }
    });
    return clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
}

/** The relation's name in the page query, so `ORDER BY` reads its columns and not the `::text` output of the same name. */
const ROW = quoteIdent("_corabase_row");

/** What tells apart two rows of a relation with no primary key. */
const ROW_IDENTITY: Record<RelationKind, string[]> = {
    table: [`${ROW}.ctid`],
    materialized_view: [`${ROW}.ctid`],
    partitioned_table: [`${ROW}.tableoid`, `${ROW}.ctid`],
    view: [`${ROW}::text`],
    foreign_table: [`${ROW}::text`]
};

/**
 * One page of rows, ordered by the chosen column, then by the primary key so
 * pages never overlap — or, without one, by where the row is.
 */
export function buildRowsQuery(input: RowsQueryInput): BuiltQuery {
    const params: unknown[] = [];
    const where = buildWhere(input.filters, input.columns, params);
    const order: string[] = [];
    if (input.orderBy) {
        const column = columnByName(input.columns, input.orderBy, "orderBy");
        const value = `${ROW}.${quoteIdent(column.name)}${column.sortable ? "" : "::text"}`;
        order.push(`${value} ${input.direction === "desc" ? "DESC" : "ASC"} NULLS LAST`);
    }
    const key = primaryKeyColumns(input.columns);
    for (const column of key) {
        if (column.name !== input.orderBy) order.push(`${ROW}.${quoteIdent(column.name)} ASC`);
    }
    // A view with no order asked for keeps the one it is written with.
    const ownOrder = input.kind === "view" || input.kind === "foreign_table";
    if (key.length === 0 && (input.orderBy || (input.everyPage && !ownOrder))) order.push(...ROW_IDENTITY[input.kind]);
    const limit = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(input.limit)));
    const offset = Math.max(0, Math.floor(input.offset));
    params.push(limit, offset);
    const sql = `SELECT ${selectList(input.columns)} FROM ${relationRef(input.schema, input.table)} AS ${ROW}${where}`
        + `${order.length > 0 ? ` ORDER BY ${order.join(", ")}` : ""}`
        + ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
    return { sql, params };
}

/**
 * Counts matching rows up to {@link EXACT_COUNT_LIMIT} + 1. A result past the
 * limit means "more than that": the caller shows the planner's estimate
 * instead of scanning a large table to the end.
 */
export function buildCountQuery(input: Omit<RowsQueryInput, "kind" | "limit" | "offset" | "orderBy" | "direction" | "everyPage">): BuiltQuery {
    const params: unknown[] = [];
    const where = buildWhere(input.filters, input.columns, params);
    params.push(EXACT_COUNT_LIMIT + 1);
    return {
        sql: `SELECT count(*)::bigint AS total FROM (SELECT 1 FROM ${relationRef(input.schema, input.table)}${where} LIMIT $${params.length}) AS matched`,
        params
    };
}

function writableColumn(columns: readonly RowColumn[], name: string, label: string): RowColumn {
    const column = columnByName(columns, name, label);
    if (column.generated) {
        throw ApiError.badRequest(`Column "${column.name}" is generated and cannot be written.`, "INVALID_INPUT");
    }
    return column;
}

/** A row's values as the request sent them: column → text, or `null` to store NULL. */
export function parseRowValues(raw: unknown, label: string): Record<string, string | null> {
    if (!isRecord(raw)) throw ApiError.badRequest(`${label} must be an object of column → value.`, "INVALID_INPUT");
    const values: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(raw)) {
        values[key] = value === null || value === undefined ? null : typeof value === "string" ? value : JSON.stringify(value);
    }
    return values;
}

export function primaryKeyColumns<C extends CatalogColumn>(columns: readonly C[]): C[] {
    return columns.filter(column => column.primaryKey);
}

function keyClause(key: Record<string, string | null>, pk: readonly RowColumn[], params: unknown[]): string {
    return pk.map(column => {
        const value = key[column.name];
        if (value === undefined || value === null) {
            throw ApiError.badRequest(`The row key is missing primary key column "${column.name}".`, "INVALID_INPUT");
        }
        params.push(value);
        return `${quoteIdent(column.name)} = CAST($${params.length} AS ${column.compareAs})`;
    }).join(" AND ");
}

function requirePrimaryKey(columns: readonly RowColumn[]): RowColumn[] {
    const pk = primaryKeyColumns(columns);
    if (pk.length === 0) {
        throw ApiError.badRequest(
            "This relation has no primary key, so a row cannot be addressed for an update or delete. Add a primary key, or use the SQL editor.",
            "NO_PRIMARY_KEY"
        );
    }
    return pk;
}

/**
 * The first of `values` that `column` could only hold changed, with what it
 * would become. Postgres rounds a number or a time to the column's precision
 * on its own, and a cast cuts a string, so neither can be left to the write.
 * `now` is a moment, not a value somebody typed to the microsecond.
 */
export function buildFitCheck(column: RowColumn, values: readonly string[]): BuiltQuery {
    const kept = `CAST(CAST(v AS ${column.type}) AS ${column.compareAs})`;
    return {
        sql: `SELECT v AS value, ${kept}::text AS kept FROM unnest(CAST($1 AS text[])) AS given(v)`
            + ` WHERE v !~* '^\\s*now\\s*$' AND CAST(v AS ${column.compareAs}) IS DISTINCT FROM ${kept} LIMIT 1`,
        params: [[...values]]
    };
}

/** The values of `rows` to check with {@link buildFitCheck}, by column. */
export function valuesToFit(
    columns: readonly RowColumn[],
    rows: readonly Record<string, string | null>[]
): { column: RowColumn; values: string[] }[] {
    return columns.filter(column => column.limited).flatMap(column => {
        const values = new Set<string>();
        for (const row of rows) {
            const value = row[column.name];
            if (typeof value === "string") values.add(value);
        }
        return values.size > 0 ? [{ column, values: [...values] }] : [];
    });
}

/**
 * One multi-row INSERT, so a batch lands whole or not at all. A column a row
 * leaves out takes its default (`DEFAULT`), not NULL.
 */
export function buildInsert(
    schema: string,
    table: string,
    columns: readonly RowColumn[],
    rows: readonly Record<string, string | null>[]
): BuiltQuery {
    if (rows.length === 0) throw ApiError.badRequest("`rows` must contain at least one row.", "INVALID_INPUT");
    if (rows.length > MAX_WRITE_ROWS) {
        throw ApiError.badRequest(`At most ${MAX_WRITE_ROWS} rows can be inserted in one request.`, "INVALID_INPUT");
    }
    const names = [...new Set(rows.flatMap(row => Object.keys(row)))];
    const targets = names.map(name => writableColumn(columns, name, "Column"));
    const target = relationRef(schema, table);
    if (targets.length === 0) {
        if (rows.length > 1) {
            throw ApiError.badRequest("Rows with no values can only be inserted one at a time.", "INVALID_INPUT");
        }
        return { sql: `INSERT INTO ${target} DEFAULT VALUES RETURNING ${selectList(columns)}`, params: [] };
    }
    const params: unknown[] = [];
    const tuples = rows.map(row => `(${targets.map(column => {
        if (!(column.name in row)) return "DEFAULT";
        params.push(row[column.name]);
        return `CAST($${params.length} AS ${column.writeAs})`;
    }).join(", ")})`);
    return {
        sql: `INSERT INTO ${target} (${targets.map(column => quoteIdent(column.name)).join(", ")}) VALUES ${tuples.join(", ")} RETURNING ${selectList(columns)}`,
        params
    };
}

export function buildUpdate(
    schema: string,
    table: string,
    columns: readonly RowColumn[],
    key: Record<string, string | null>,
    values: Record<string, string | null>
): BuiltQuery {
    const pk = requirePrimaryKey(columns);
    const entries = Object.entries(values);
    if (entries.length === 0) throw ApiError.badRequest("`values` must change at least one column.", "INVALID_INPUT");
    const params: unknown[] = [];
    const sets = entries.map(([name, value]) => {
        const column = writableColumn(columns, name, "Column");
        params.push(value);
        return `${quoteIdent(column.name)} = CAST($${params.length} AS ${column.writeAs})`;
    });
    const where = keyClause(key, pk, params);
    return {
        sql: `UPDATE ${relationRef(schema, table)} SET ${sets.join(", ")} WHERE ${where} RETURNING ${selectList(columns)}`,
        params
    };
}

export function buildDelete(
    schema: string,
    table: string,
    columns: readonly RowColumn[],
    keys: readonly Record<string, string | null>[]
): BuiltQuery {
    const pk = requirePrimaryKey(columns);
    if (keys.length === 0) throw ApiError.badRequest("`keys` must name at least one row.", "INVALID_INPUT");
    if (keys.length > MAX_WRITE_ROWS) {
        throw ApiError.badRequest(`At most ${MAX_WRITE_ROWS} rows can be deleted in one request.`, "INVALID_INPUT");
    }
    const params: unknown[] = [];
    const clauses = keys.map(key => `(${keyClause(key, pk, params)})`);
    return {
        sql: `DELETE FROM ${relationRef(schema, table)} WHERE ${clauses.join(" OR ")} RETURNING 1 AS deleted`,
        params
    };
}

/** RFC 4180: a field holding a comma, quote or line break is quoted, quotes doubled; NULL is an empty field. */
export function csvField(value: unknown): string {
    if (value === null || value === undefined) return "";
    const textValue = String(value);
    return /[",\r\n]/.test(textValue) ? `"${textValue.replace(/"/g, '""')}"` : textValue;
}
