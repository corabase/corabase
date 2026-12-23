/**
 * The storage parameters `db push` keeps: `fillfactor`, `autovacuum_*` and the
 * rest of what `ALTER TABLE … SET (…)` tunes, on a table or one of its indexes.
 *
 * A table definition has no word for them, so whoever runs the database sets
 * them by hand. Atlas reads their absence from `schema.sql` as "none": a push
 * reset every one, and for a primary key's index planned to key the table
 * again. As with a DEFAULT the database owns (`push-kept-defaults.ts`), the
 * desired state is made to agree with the database before Atlas plans.
 *
 * Not a view's: `security_invoker` there is Corabase's own.
 */
import type { Queryable } from "./ensure-tables";

export interface KeptStorageParameters {
    schema: string;
    table: string;
    /** The index they are on, `null` for the table itself. */
    index: string | null;
    parameters: { name: string; value: string }[];
}

const STORAGE_PARAMETERS_SQL = `
    SELECT n.nspname AS "schema", COALESCE(t.relname, c.relname) AS "table",
           CASE WHEN t.oid IS NOT NULL THEN c.relname END AS "index",
           (SELECT json_agg(json_build_object('name', o.option_name, 'value', o.option_value) ORDER BY o.option_name)
            FROM pg_options_to_table(c.reloptions) o) AS "parameters"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
    LEFT JOIN pg_class t ON t.oid = i.indrelid
    WHERE c.relkind IN ('r', 'p', 'i', 'I') AND cardinality(c.reloptions) > 0
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
    ORDER BY 1, 2, 3 NULLS FIRST
`;

/** The live storage parameters of `tables` and their indexes. */
export async function readKeptStorage(client: Queryable, tables: readonly { schema: string; table: string }[]): Promise<KeptStorageParameters[]> {
    const { rows } = await client.query<KeptStorageParameters>(STORAGE_PARAMETERS_SQL);
    return rows.filter(row => tables.some(({ schema, table }) => row.schema === schema && row.table === table));
}

const ident = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/**
 * `schema.sql` with the kept parameters appended. `IF EXISTS`, because an index
 * the schema does not state is in the database and not in this file.
 */
export function withKeptStorage(desiredSql: string, kept: readonly KeptStorageParameters[]): string {
    if (kept.length === 0) return desiredSql;
    const statements = kept.map(({ schema, table, index, parameters }) =>
        `ALTER ${index === null ? "TABLE" : "INDEX"} IF EXISTS ${ident(schema)}.${ident(index ?? table)} ` +
        `SET (${parameters.map(({ name, value }) => `${ident(name)} = ${literal(value)}`).join(", ")});`);
    return `${desiredSql.replace(/\s*$/, "\n")}\n` +
        "-- Storage parameters set in the database, read before planning so the push leaves them as they are.\n" +
        `${statements.join("\n")}\n`;
}
