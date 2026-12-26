/**
 * The vector columns of a declared table that the table no longer declares.
 *
 * Atlas plans in a scratch database without pgvector, and a declared vector
 * column is kept from it (`vectorExcludePatterns`). One the declaration lost
 * was not, so Atlas replayed the live table there and stopped on `type
 * "public.vector" does not exist`: every push failed from then on. It is kept
 * from Atlas too, and the push adds the drop to the plan itself, to be
 * approved like any other.
 *
 * Side-effect free, so it is unit-tested without a database.
 */
import { atlasExcludePattern } from "./atlas-exclude";
import type { SchemaPlan } from "./plan/types";

/** A column of one of pgvector's types, and the indexes that read it. */
export interface LiveVectorColumn {
    schema: string;
    table: string;
    column: string;
    /** As `format_type` spells it, without its schema or dimensions: `vector`, `halfvec`, `vector[]`. */
    type: string;
    indexes: string[];
}

export const LIVE_VECTOR_COLUMNS_SQL = `
    SELECT n.nspname::text AS schema, c.relname::text AS table, a.attname::text AS column,
           t.typname || CASE WHEN col.oid = t.oid THEN '' ELSE '[]' END AS type,
           ARRAY(SELECT i.relname::text FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
                 WHERE x.indrelid = c.oid AND a.attnum = ANY (x.indkey::int2[]) ORDER BY 1) AS indexes
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type col ON col.oid = a.atttypid
    JOIN pg_type t ON t.oid = CASE WHEN col.typcategory = 'A' AND col.typelem <> 0 THEN col.typelem ELSE col.oid END
    JOIN pg_depend d ON d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e'
    JOIN pg_extension e ON e.oid = d.refobjid AND e.extname = 'vector'
    WHERE a.attnum > 0 AND NOT a.attisdropped
    ORDER BY 1, 2, a.attnum
`;

export interface RemovedVectors {
    /** No longer declared at all. */
    gone: LiveVectorColumn[];
    /** Declared as a column of another type now. */
    retyped: LiveVectorColumn[];
}

export function removedVectors(live: readonly LiveVectorColumn[], plan: Pick<SchemaPlan, "tables">): RemovedVectors {
    const removed: RemovedVectors = { gone: [], retyped: [] };
    for (const column of live) {
        const table = plan.tables.find(({ schema, table: name }) => schema === column.schema && name === column.table);
        if (!table || table.vectorColumns.some(declared => declared.column === column.column)) continue;
        const declared = table.columns.find(each => each.column === column.column);
        if (!declared) removed.gone.push(column);
        // `col.custom()` may name one of pgvector's own types.
        else if (declared.type.kind !== "custom") removed.retyped.push(column);
    }
    return removed;
}

export const removedVectorExcludes = (gone: readonly LiveVectorColumn[]): string[] => gone.flatMap(({ schema, table, column, indexes }) =>
    [column, ...indexes].map(name => atlasExcludePattern(schema, table, name)));

const quoted = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;

export const removedVectorDrops = (gone: readonly LiveVectorColumn[]): string[] =>
    gone.map(({ schema, table, column }) => `ALTER TABLE ${quoted(schema)}.${quoted(table)} DROP COLUMN ${quoted(column)}`);
