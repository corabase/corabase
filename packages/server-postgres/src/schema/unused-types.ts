/**
 * The enums, domains and ranges in the declared tables' schemas that no
 * declared table has a column of and `schema.sql` does not create: another
 * application's, or one left behind. Atlas would plan `DROP TYPE` for each.
 */
import { atlasExcludePattern } from "./atlas-exclude";

export interface ExistingType {
    schema: string;
    name: string;
    /** The tables with a column of it, as `schema.table`. */
    tables: string[];
}

export const EXISTING_TYPES_SQL = `
    SELECT n.nspname::text AS schema, t.typname::text AS name, ARRAY(
        SELECT DISTINCT rn.nspname || '.' || r.relname
        FROM pg_attribute a
        JOIN pg_class r ON r.oid = a.attrelid AND r.relkind IN ('r', 'p')
        JOIN pg_namespace rn ON rn.oid = r.relnamespace
        JOIN pg_type col ON col.oid = a.atttypid
        WHERE a.attnum > 0 AND NOT a.attisdropped
          AND (col.oid = t.oid OR (col.typcategory = 'A' AND col.typelem = t.oid))
    ) AS tables
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype IN ('e', 'd', 'r') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
`;

export function unusedTypeExcludes(types: readonly ExistingType[], managed: readonly string[], desiredSql: string): string[] {
    const schemas = new Set(managed.map(table => table.split(".")[0]));
    const quoted = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
    return types
        .filter(({ schema, name, tables }) => schemas.has(schema)
            && !tables.some(table => managed.includes(table))
            && !desiredSql.includes(`CREATE TYPE ${quoted(schema)}.${quoted(name)}`)
            // The pattern would hide a declared table of that name as well.
            && !managed.includes(`${schema}.${name}`))
        .map(({ schema, name }) => atlasExcludePattern(schema, name));
}
