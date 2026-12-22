import { getTableConfig, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
import { getTableColumns, is, Param, SQL, sql } from "drizzle-orm";
import type { DrizzleClient } from "../interfaces";
import { rowsOfResult } from "../utils/result-rows";

/**
 * Inserting rows the caller may add and not read.
 *
 * Postgres holds the row an `INSERT … RETURNING` answers with to the table's
 * SELECT policies, so a caller whose policies let them insert and not select
 * can only insert without `RETURNING` — and then nothing says what was stored,
 * not even the key. The server still needs it: the hooks, the history entry
 * and the realtime event of a row all name it.
 *
 * So what the database would fill in is worked out first, by the database, as
 * the caller: each column's default is evaluated and each value sent is cast to
 * its column's type, in one statement that reads no table. The INSERT then
 * writes exactly those values. Nothing is read with more rights than the
 * caller has, and what it cannot know stays out: a generated column is
 * absent, and a change made by a trigger is not seen.
 */
export interface UnreadableInsert {
    /** The values to insert, the defaults worked out here among them. */
    values: Record<string, unknown>[];
    /** Each row as it will be stored, decoded as a read decodes it. */
    rows: Record<string, unknown>[];
    /** Whether a `GENERATED ALWAYS` identity was filled, which the INSERT has to override. */
    overridesIdentity: boolean;
}

/** What the catalogue says about a column. */
interface ColumnFacts {
    type: string;
    /** The expression that fills the column when a row leaves it out. */
    fill: string | null;
    generated: boolean;
    identityAlways: boolean;
}

const quoteIdent = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;

async function columnFacts(tx: DrizzleClient, table: PgTable): Promise<Map<string, ColumnFacts>> {
    const { name, schema } = getTableConfig(table);
    const relation = schema ? `${quoteIdent(schema)}.${quoteIdent(name)}` : quoteIdent(name);
    const result = await tx.execute(sql`
        SELECT a.attname AS name,
               format_type(a.atttypid, a.atttypmod) AS type,
               CASE WHEN a.attidentity <> '' THEN format('nextval(%L::regclass)', pg_get_serial_sequence(${relation}::text, a.attname::text))
                    WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS fill,
               a.attgenerated <> '' AS generated,
               a.attidentity = 'a' AS identity_always
        FROM pg_catalog.pg_attribute a
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = ${relation}::text::regclass AND a.attnum > 0 AND NOT a.attisdropped
    `);
    return new Map(rowsOfResult(result).map(row => [String(row.name), {
        type: String(row.type),
        fill: row.fill === null || row.fill === undefined ? null : String(row.fill),
        generated: row.generated === true,
        identityAlways: row.identity_always === true
    }]));
}

/**
 * Work out what inserting `data` stores, for `columns` — the ones a read of the
 * table selects, by key. `tx` is the caller's own transaction.
 */
export async function planUnreadableInsert(
    tx: DrizzleClient,
    table: PgTable,
    columns: Record<string, AnyPgColumn>,
    data: readonly Record<string, unknown>[]
): Promise<UnreadableInsert> {
    const facts = await columnFacts(tx, table);
    const factsOf = (column: AnyPgColumn): ColumnFacts => {
        const known = facts.get(column.name);
        if (!known) throw new Error(`Column "${column.name}" is not in the database's table "${getTableConfig(table).name}".`);
        return known;
    };
    const read = Object.entries(columns).filter(([, column]) => !factsOf(column).generated);

    // Values the table definition computes in this process, as the INSERT would.
    const given = data.map(row => {
        const values = { ...row };
        for (const [key, column] of Object.entries(getTableColumns(table))) {
            if (values[key] === undefined && column.defaultFn) values[key] = column.defaultFn();
        }
        return values;
    });
    const cell = (row: Record<string, unknown>, key: string, column: AnyPgColumn): SQL => {
        const { type, fill } = factsOf(column);
        const value = row[key];
        const written = value !== undefined
            ? (is(value, SQL) ? value : sql`${new Param(value, column)}`)
            : sql.raw(fill ?? "NULL");
        return sql`CAST((${written}) AS ${sql.raw(type)})`;
    };

    const aliases = read.map((_, i) => sql.identifier(`c${i}`));
    const source = sql`(VALUES ${sql.join(
        given.map(row => sql`(${sql.join(read.map(([key, column]) => cell(row, key, column)), sql`, `)})`),
        sql`, `
    )}) AS "written"(${sql.join(aliases, sql`, `)})`;
    const rows: Record<string, unknown>[] = await tx
        .select(Object.fromEntries(read.map(([key, column], i) => [key, sql`"written".${aliases[i]}`.mapWith(column)])))
        .from(source);

    const filled = read.filter(([, column]) => factsOf(column).fill !== null);
    const always = read.filter(([, column]) => factsOf(column).identityAlways);
    return {
        values: given.map((row, i) => {
            const values = { ...row };
            for (const [key] of filled) if (values[key] === undefined) values[key] = rows[i][key];
            return values;
        }),
        rows,
        // Not when a row names the identity itself: that stays Postgres's to refuse.
        overridesIdentity: always.length > 0 && given.every(row => always.every(([key]) => row[key] === undefined))
    };
}
