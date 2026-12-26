/**
 * What a table can be written with that Atlas does not bring along: an
 * extension (`citext`, `uuid_generate_v4()`), a domain, a range or composite
 * type, an enum in a schema the project does not declare, a function or a
 * sequence of the database's own that a DEFAULT, a generated column or an index
 * calls, or, in a migration a diff replays, a policy or a view.
 *
 * Atlas plans in an empty scratch database, twice: it replays the declared
 * tables there, clears it, and replays the live ones. A type it has no model of
 * (on its free tier, nearly all of these) is in neither, so `cora db push` and
 * `cora db generate` failed with `type "citext" does not exist` for a project
 * `cora schema introspect` had just written.
 *
 * Made in the scratch database beforehand, they would go with the clearing,
 * which drops every schema. So an event trigger makes each one just before the
 * first statement that names it, however often the database is cleared, and a
 * migration that creates one itself still can. It lives in `crdb_internal`, a
 * name Atlas takes for a system schema and leaves alone.
 */
import { CORABASE_SCHEMA } from "@corabase/types";

import { atlasExcludePattern } from "./atlas-exclude";

/** Something the live database has, and the statement that makes one like it. */
export interface ScratchType {
    kind: "extension" | "domain" | "range" | "composite" | "enum" | "function" | "sequence";
    schema: string;
    name: string;
    /** What a statement that needs it says: its name, or those of an extension's types, functions and operator classes. */
    names: string[];
    /** The live tables with a column of it, each as `"schema"."table"`; of a needed one, those that are declared. */
    usedBy: string[];
    /** Whether it is there already, as an SQL condition. */
    present: string;
    create: string;
    /** Its schema is on the live database's `search_path`, so a statement may leave the schema out. */
    onPath: boolean;
}

/** One type or extension that could not be made in the scratch database. */
export interface RefusedScratchType {
    label: string;
    reason: string;
}

/** Whether Atlas makes the sequence `s` with the column it counts for, as an SQL condition. */
export const COMES_WITH_ITS_COLUMN = `EXISTS (
          SELECT 1 FROM pg_depend d
          LEFT JOIN pg_class o ON o.oid = d.refobjid
          LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
          WHERE d.classid = 'pg_class'::regclass AND d.objid = s.oid
            AND (d.deptype IN ('i', 'e') OR (d.deptype = 'a' AND s.relname ~ '^[A-Za-z0-9_$]+$' AND s.relname = o.relname || '_' || a.attname || '_seq')))`;

/**
 * Every extension and type of the live database that a column could be of. Read
 * with an empty `search_path`, for `format_type` to name each schema.
 *
 * An extension with a table of its own (PostGIS) is left out: Atlas would take
 * the table for one of the project's. pgvector is there for a statement that
 * names one of its types, a migration or a `col.custom("halfvec(3)")`, and has
 * no `usedBy`: Atlas never sees a live vector column (`getVectorExcludes`,
 * `removedVectorExcludes`), so most pushes plan without it.
 *
 * A domain is copied without its CHECK: planning reads the name and the base
 * type, and the CHECK may call a function the scratch database does not have.
 *
 * A function is copied as what it takes and returns, and does nothing: planning
 * never calls it, and what it does may need tables that are not there. One over
 * a table's row is left out, for the same reason. A sequence is one Atlas
 * does not make with its column: no column owns it, or it is not called
 * `<table>_<column>_seq` (the table was renamed), or that name needs quotes.
 *
 * `$1` is the schemas on the connection's own `search_path`.
 */
export const SCRATCH_TYPES_SQL = `
    WITH uses AS (
        SELECT CASE WHEN col.typcategory = 'A' AND col.typelem <> 0 THEN col.typelem ELSE col.oid END AS type,
               array_agg(DISTINCT format('"%s"."%s"', n.nspname, c.relname)) AS tables
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_type col ON col.oid = a.atttypid
        WHERE a.attnum > 0 AND NOT a.attisdropped AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        GROUP BY 1
    ), members AS (
        SELECT d.refobjid AS ext, COALESCE(t.typname, p.proname, o.opcname)::text AS name,
               d.classid = 'pg_class'::regclass AND c.relkind = 'r' AS is_table, t.oid IS NOT NULL AS is_type, u.tables
        FROM pg_depend d
        LEFT JOIN pg_type t ON d.classid = 'pg_type'::regclass AND t.oid = d.objid
        LEFT JOIN pg_proc p ON d.classid = 'pg_proc'::regclass AND p.oid = d.objid
        LEFT JOIN pg_opclass o ON d.classid = 'pg_opclass'::regclass AND o.oid = d.objid
        LEFT JOIN pg_class c ON d.classid = 'pg_class'::regclass AND c.oid = d.objid
        LEFT JOIN uses u ON u.type = t.oid
        WHERE d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e'
    ), calls AS (
        SELECT d.refclassid AS class, d.refobjid AS id, array_agg(DISTINCT format('"%s"."%s"', n.nspname, c.relname)) AS tables
        FROM pg_depend d
        LEFT JOIN pg_attrdef def ON d.classid = 'pg_attrdef'::regclass AND def.oid = d.objid
        LEFT JOIN pg_index i ON d.classid = 'pg_class'::regclass AND i.indexrelid = d.objid
        JOIN pg_class c ON c.oid = COALESCE(def.adrelid, i.indrelid)
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE d.refclassid IN ('pg_proc'::regclass, 'pg_class'::regclass)
        GROUP BY 1, 2
    )
    SELECT 'extension' AS kind, n.nspname::text AS schema, e.extname::text AS name, 0::bigint AS place,
           (SELECT array_agg(DISTINCT m.name) FROM members m WHERE m.ext = e.oid AND m.name IS NOT NULL AND (m.is_type OR e.extname <> 'vector')) AS names,
           (SELECT array_agg(DISTINCT used.t) FROM members m, unnest(m.tables) AS used(t) WHERE m.ext = e.oid AND e.extname <> 'vector') AS "usedBy",
           format('EXISTS (SELECT 1 FROM pg_extension WHERE extname = %L)', e.extname) AS present,
           format('CREATE EXTENSION IF NOT EXISTS %I SCHEMA %I', e.extname, n.nspname) AS create,
           n.nspname = ANY ($1::text[]) AS "onPath"
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname <> 'pg_catalog'
      AND NOT EXISTS (SELECT 1 FROM members m WHERE m.ext = e.oid AND m.is_table)
    UNION ALL
    SELECT CASE t.typtype WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range' WHEN 'e' THEN 'enum' ELSE 'composite' END,
           n.nspname::text, t.typname::text, t.oid::bigint, ARRAY[t.typname::text], u.tables,
           format('to_regtype(%L) IS NOT NULL', format('%I.%I', n.nspname, t.typname)),
           CASE t.typtype
               WHEN 'd' THEN format('CREATE DOMAIN %I.%I AS %s', n.nspname, t.typname, format_type(t.typbasetype, t.typtypmod))
                   || COALESCE((SELECT format(' COLLATE %I.%I', cn.nspname, co.collname) FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace
                       WHERE co.oid = t.typcollation AND t.typcollation <> (SELECT b.typcollation FROM pg_type b WHERE b.oid = t.typbasetype)), '')
               WHEN 'r' THEN format('CREATE TYPE %I.%I AS RANGE (subtype = %s)', n.nspname, t.typname,
                   format_type((SELECT r.rngsubtype FROM pg_range r WHERE r.rngtypid = t.oid), NULL))
               WHEN 'e' THEN format('CREATE TYPE %I.%I AS ENUM (%s)', n.nspname, t.typname,
                   (SELECT string_agg(quote_literal(l.enumlabel), ', ' ORDER BY l.enumsortorder) FROM pg_enum l WHERE l.enumtypid = t.oid))
               ELSE format('CREATE TYPE %I.%I AS (%s)', n.nspname, t.typname,
                   (SELECT string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ' ORDER BY a.attnum)
                    FROM pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped))
           END,
           n.nspname = ANY ($1::text[])
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    LEFT JOIN pg_class rel ON rel.oid = t.typrelid
    LEFT JOIN uses u ON u.type = t.oid
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND (t.typtype IN ('d', 'r', 'e') OR (t.typtype = 'c' AND rel.relkind = 'c'))
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
    UNION ALL
    SELECT 'function', n.nspname::text, p.proname::text, p.oid::bigint, ARRAY[p.proname::text], calls.tables,
           format('to_regprocedure(%L) IS NOT NULL', p.oid::regprocedure),
           format('CREATE FUNCTION %I.%I(%s) RETURNS %s LANGUAGE plpgsql %s AS %L', n.nspname, p.proname, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
               CASE p.provolatile WHEN 'i' THEN 'IMMUTABLE' WHEN 's' THEN 'STABLE' ELSE 'VOLATILE' END, 'BEGIN RETURN NULL; END'),
           n.nspname = ANY ($1::text[])
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    LEFT JOIN calls ON calls.class = 'pg_proc'::regclass AND calls.id = p.oid
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', '${CORABASE_SCHEMA}') AND p.prokind = 'f' AND NOT p.proretset
      AND NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_class rel ON rel.oid = t.typrelid AND rel.relkind <> 'c' WHERE t.oid = p.prorettype OR t.oid = ANY (p.proargtypes))
      AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    UNION ALL
    SELECT 'sequence', n.nspname::text, s.relname::text, s.oid::bigint, ARRAY[s.relname::text], calls.tables,
           format('to_regclass(%L) IS NOT NULL', format('%I.%I', n.nspname, s.relname)),
           format('CREATE SEQUENCE %I.%I', n.nspname, s.relname),
           n.nspname = ANY ($1::text[])
    FROM pg_class s
    JOIN pg_namespace n ON n.oid = s.relnamespace
    LEFT JOIN calls ON calls.class = 'pg_class'::regclass AND calls.id = s.oid
    WHERE s.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema', '${CORABASE_SCHEMA}')
      AND NOT ${COMES_WITH_ITS_COLUMN}
    ORDER BY place
`;

/**
 * What the live tables run beside their types: a column's DEFAULT, an index's
 * operator class. Atlas replays those too.
 */
export const LIVE_EXPRESSIONS_SQL = `
    SELECT format('"%s"."%s"', n.nspname, c.relname) AS "table", string_agg(e.sql, ' ') AS sql
    FROM (
        SELECT adrelid AS rel, pg_get_expr(adbin, adrelid) AS sql FROM pg_attrdef
        UNION ALL SELECT indrelid, pg_get_indexdef(indexrelid) FROM pg_index
    ) e
    JOIN pg_class c ON c.oid = e.rel
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    GROUP BY 1
`;

const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const ident = (value: string): string => `"${value.replace(/"/g, "\"\"")}"`;
const escaped = (name: string): string => name.replace(/[^A-Za-z0-9_]/g, "\\$&");
const wordPattern = (names: readonly string[]): string => `\\y(${names.map(escaped).join("|")})\\y`;
const says = (sql: string, names: readonly string[]): boolean => new RegExp(wordPattern(names).replace(/\\y/g, "\\b"), "i").test(sql);
/**
 * What a statement of the type says. An enum's name is an everyday word
 * (`status`), so a column called that is no mention of it: its schema comes
 * first, or, on the `search_path`, a column's name does.
 */
const mentionPattern = ({ kind, schema, name, names, onPath }: ScratchType): string => {
    // A call: a function's name is an everyday word too.
    if (kind === "function") return `(${names.map(each => `("${escaped(each.replace(/"/g, "\"\""))}"|\\y${escaped(each)})\\s*\\(`).join("|")})`;
    if (kind !== "enum") return wordPattern(names);
    const either = (value: string): string => `("${escaped(value.replace(/"/g, "\"\""))}"|\\y${escaped(value)}\\y)`;
    return `${either(schema)}\\s*\\.\\s*${either(name)}${onPath ? `|"\\s+${either(name)}` : ""}`;
};
const mentions = (sql: string, type: ScratchType): boolean => new RegExp(mentionPattern(type).replace(/\\y/g, "\\b"), "i").test(sql);

/**
 * Those of `types` that planning from `sql` (the declared tables, and the
 * migrations a diff replays) needs: named there, or by the live copy of a table
 * it creates, which Atlas replays as well.
 */
export function neededScratchTypes(
    types: readonly ScratchType[],
    sql: string,
    live: readonly { table: string; sql: string }[]
): ScratchType[] {
    // Without a table there is no statement to make them before.
    if (!/\bCREATE TABLE\b/i.test(sql)) return [];
    // An enum of a schema the project declares is Atlas's own to create and drop.
    // Unless the tables name one they do not declare (`col.custom({ dataType: "mood" })`).
    const isAtlass = (type: ScratchType): boolean => sql.includes(`CREATE TABLE "${type.schema}".`)
        && (!mentions(sql, type) || sql.includes(`CREATE TYPE ${ident(type.schema)}.${ident(type.name)}`));
    const candidates = types.filter(type => type.names.length > 0 && (type.kind !== "enum" || !isAtlass(type)));
    const said = [sql, ...live.filter(each => sql.includes(each.table)).map(each => each.sql)].join("\n");
    const names = new Map(candidates.map(type => [type, new Set(type.names)]));
    // A domain over citext needs citext before it: a statement naming the one names the other.
    for (const type of [...candidates].reverse()) {
        for (const base of candidates) {
            if (base === type || !says(type.kind === "function" ? type.create : type.create.replace(/^.*? AS /, ""), base.names)) continue;
            for (const name of names.get(type) ?? []) names.get(base)?.add(name);
        }
    }
    return candidates
        .map(type => ({ ...type, names: [...names.get(type) ?? []], usedBy: type.usedBy.filter(table => sql.includes(table)) }))
        .filter(type => type.usedBy.length > 0 || mentions(type.kind === "extension" && type.name === "vector" ? sql : said, type));
}

/**
 * A migration without the statements that create or drop an enum the scratch
 * database was given. It is not one of the project's: like an extension, the
 * database a migration runs on has it already.
 */
export function withoutScratchEnums(migrationSql: string, types: readonly ScratchType[]): string {
    return types.filter(type => type.kind === "enum").reduce((out, type) => {
        const name = `${ident(type.schema)}.${ident(type.name)}`.replace(/[^A-Za-z0-9_"]/g, "\\$&");
        return out.replace(new RegExp(`^(?:-- .*\\n)?(?:CREATE TYPE ${name} AS ENUM \\((?:'(?:[^']|'')*'(?:, )?)*\\)|DROP TYPE ${name});\\n?`, "gm"), "");
    }, migrationSql);
}

/** Takes {@link scratchTypesSetupSql} out again, for a database that is not dropped afterwards. */
export const SCRATCH_TYPES_TEARDOWN_SQL =
    "DROP EVENT TRIGGER IF EXISTS corabase_scratch_types; DROP SCHEMA IF EXISTS crdb_internal CASCADE;";

/**
 * What makes `types` in the scratch database whenever a statement needs one.
 *
 * With `everyEnum`, an enum the live tables use with the first table, needed or
 * not. A push wants that: Atlas does model an enum, and one the declared tables
 * no longer use was one to drop, though it is not the project's. One they are
 * about to use waits for them: Atlas creates it itself for the live tables,
 * where it found it, and it may not be there already. A diff wants it for none:
 * a migration it replays may create the enum itself.
 */
export function scratchTypesSetupSql(types: readonly ScratchType[], everyEnum: boolean): string {
    const schemas = [...new Set(types.map(type => type.schema))];
    const onPath = [...new Set(types.filter(type => type.onPath && type.schema !== "public").map(type => type.schema))];
    // The schemas every time, not with their first type: one side of Atlas's
    // comparison having a schema the other lacks is a schema to create or drop.
    const steps = [
        ...schemas.map(schema => `EXECUTE ${literal(`CREATE SCHEMA IF NOT EXISTS ${ident(schema)}`)};`),
        ...types.map(type => `IF ${everyEnum && type.kind === "enum" && type.usedBy.length > 0 ? "true" : `current_query() ~* ${literal(mentionPattern(type))}`} AND NOT (${type.present}) THEN EXECUTE ${literal(type.create)}; END IF;`),
        ...(onPath.length > 0
            ? [`PERFORM set_config('search_path', current_setting('search_path') || ${literal(onPath.map(schema => `, ${ident(schema)}`).join(""))}, true);`]
            : [])
    ];
    return `${SCRATCH_TYPES_TEARDOWN_SQL}
CREATE SCHEMA crdb_internal;
CREATE FUNCTION crdb_internal.corabase_scratch_types() RETURNS event_trigger LANGUAGE plpgsql AS $corabase_scratch$
BEGIN
    -- What it makes would call it again.
    IF current_setting('corabase.scratch_types', true) = 'on' THEN RETURN; END IF;
    PERFORM set_config('corabase.scratch_types', 'on', true);
    ${steps.join("\n    ")}
    PERFORM set_config('corabase.scratch_types', 'off', true);
END
$corabase_scratch$;
CREATE EVENT TRIGGER corabase_scratch_types ON ddl_command_start
    WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE', 'CREATE INDEX', 'CREATE POLICY', 'ALTER POLICY', 'CREATE VIEW') EXECUTE FUNCTION crdb_internal.corabase_scratch_types();`;
}

/**
 * `excludes` for a push that copies `types`: a schema one of them is in is on
 * both sides of Atlas's comparison now. Excluded by name, it was missing from
 * one, and Atlas aborts a plan that does not end at the desired state. What is
 * in it stays excluded.
 *
 * An enum is one of the things Atlas does model, and it reads the one a
 * column is of whatever the excludes say, so everything else in its schema is
 * excluded by name. `objectsIn` names them.
 */
export async function excludesBesideScratchTypes(
    excludes: readonly string[],
    types: readonly ScratchType[],
    objectsIn: (schema: string) => Promise<string[]>
): Promise<string[]> {
    const patterns = new Map(types.map(type => [atlasExcludePattern(type.schema), type.schema]));
    const out: string[] = [];
    for (const exclude of excludes) {
        if (patterns.has(exclude)) continue;
        const schema = exclude.endsWith(".*") ? patterns.get(exclude.slice(0, -2)) : undefined;
        const enums = types.filter(type => type.kind === "enum" && type.schema === schema).map(type => type.name);
        if (schema === undefined || enums.length === 0) {
            out.push(exclude);
            continue;
        }
        for (const name of await objectsIn(schema)) {
            if (!enums.includes(name)) out.push(atlasExcludePattern(schema, name));
        }
    }
    return out;
}

/** Why Atlas met a type or function it does not know, when that is one the scratch database could not be given. */
export function describeRefusedScratchTypes(stderr: string, refused: readonly RefusedScratchType[]): string | undefined {
    if (refused.length === 0 || !/(schema|type|function|operator class) .* does not exist/.test(stderr)) return undefined;
    return [
        "  Atlas plans in an empty scratch database, which could not be given everything the tables use:",
        ...refused.map(({ label, reason }) => `       ${label}: ${reason}`),
        "  CORABASE_ATLAS_DEV_URL can name an empty database on a server that has it, as a role that may create an event trigger."
    ].join("\n");
}
