/**
 * The columns and foreign keys of a database, read from `pg_catalog`.
 *
 * `information_schema` answers a different question: what this role may use. A
 * table nothing was granted on is not in it, a column left out of a
 * column-level grant is not either, and `constraint_column_usage` lists a
 * foreign key only to the owner of the table it points at. Read as "what is
 * there", that is a column that does not exist, a table to create, a foreign
 * key to report missing.
 */

/**
 * A subquery with the rows and the column names of `information_schema.columns`
 * (those Corabase reads), for every table, view and foreign table whoever may
 * use it, plus `atttypmod` and `formatted_type`: the type as Postgres spells
 * it in full.
 */
export const CATALOGUE_COLUMNS = `(
    SELECT n.nspname::text AS table_schema,
           c.relname::text AS table_name,
           a.attname::text AS column_name,
           a.attnum::int AS ordinal_position,
           CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS column_default,
           CASE WHEN a.attnotnull OR (t.typtype = 'd' AND t.typnotnull) THEN 'NO' ELSE 'YES' END AS is_nullable,
           CASE WHEN b.typelem <> 0 AND b.typlen = -1 THEN 'ARRAY'
                WHEN bn.nspname = 'pg_catalog' THEN format_type(b.oid, NULL)
                ELSE 'USER-DEFINED' END AS data_type,
           b.typname::text AS udt_name,
           information_schema._pg_char_max_length(b.oid, m.typmod)::int AS character_maximum_length,
           information_schema._pg_numeric_precision(b.oid, m.typmod)::int AS numeric_precision,
           information_schema._pg_numeric_scale(b.oid, m.typmod)::int AS numeric_scale,
           CASE WHEN a.attidentity <> '' THEN 'YES' ELSE 'NO' END AS is_identity,
           CASE a.attidentity WHEN 'a' THEN 'ALWAYS' WHEN 'd' THEN 'BY DEFAULT' END AS identity_generation,
           CASE WHEN a.attgenerated <> '' THEN 'ALWAYS' ELSE 'NEVER' END AS is_generated,
           CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin, d.adrelid) END AS generation_expression,
           a.atttypmod,
           format_type(a.atttypid, a.atttypmod) AS formatted_type
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    JOIN pg_catalog.pg_type b ON b.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
    JOIN pg_catalog.pg_namespace bn ON bn.oid = b.typnamespace
    CROSS JOIN LATERAL (SELECT CASE WHEN t.typtype = 'd' THEN t.typtypmod ELSE a.atttypmod END AS typmod) m
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relkind IN ('r', 'p', 'v', 'f') AND a.attnum > 0 AND NOT a.attisdropped
)`;

/** A subquery with one row for each column of each foreign key, beside the column it references. */
export const CATALOGUE_FOREIGN_KEYS = `(
    SELECT con.conname::text AS constraint_name,
           n.nspname::text AS table_schema,
           c.relname::text AS table_name,
           a.attname::text AS column_name,
           fn.nspname::text AS foreign_table_schema,
           f.relname::text AS foreign_table_name,
           fa.attname::text AS foreign_column_name
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class f ON f.oid = con.confrelid
    JOIN pg_catalog.pg_namespace fn ON fn.oid = f.relnamespace
    CROSS JOIN LATERAL unnest(con.conkey, con.confkey) AS k(attnum, foreign_attnum)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
    JOIN pg_catalog.pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = k.foreign_attnum
    WHERE con.contype = 'f'
)`;

/** Whether this role holds anything on the relation `oid`, or owns it: what `information_schema` lists a table by. */
export const accessibleSql = (relation: string): string =>
    `(pg_has_role(${relation}.relowner, 'USAGE') OR has_table_privilege(${relation}.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      OR has_any_column_privilege(${relation}.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))`;

/** Why a table that is in the database is not made into one of the project's. */
export const NOT_GRANTED = "this login neither owns it nor was granted anything on it, so it is taken for another application's. " +
    "To use it here, have its owner grant this login SELECT, INSERT, UPDATE and DELETE on it, and run this again.";
