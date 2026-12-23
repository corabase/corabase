/**
 * What a push may touch: the declared tables, and what belongs to them.
 *
 * Atlas plans against everything in the database it was not told to leave
 * alone, so one object missing from the exclude list is one it plans to drop:
 * another application's table that `information_schema` did not list, an enum
 * no table uses. The list is built from what Corabase could see; this reads
 * the plan that came back, and stops the push over a statement that names
 * anything else.
 *
 * Side-effect free, so it is unit-tested without Atlas or a database.
 */
import { atlasExcludePattern } from "./atlas-exclude";
import { isCorabaseIndexName } from "./table-index";

/** An object outside Postgres's own schemas, and the tables it belongs to. */
export interface CatalogueObject {
    kind: "relation" | "index" | "sequence" | "type";
    schema: string;
    name: string;
    /** `schema.table` of each: itself for a relation, the table for an index, the ones with a column of it for a type. */
    tables: readonly string[];
}

/** Every {@link CatalogueObject}, from the catalogue: an object this login holds no privilege on is there too. */
export const CATALOGUE_OBJECTS_SQL = `
    WITH relations AS (
        SELECT c.oid, c.relkind, n.nspname::text AS schema, c.relname::text AS name, n.nspname || '.' || c.relname AS qualified
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
    )
    SELECT 'relation' AS kind, schema, name, ARRAY[qualified] AS tables FROM relations WHERE relkind IN ('r', 'p', 'v', 'm', 'f')
    UNION ALL
    SELECT 'index', i.schema, i.name, ARRAY[t.qualified]
    FROM pg_index x JOIN relations i ON i.oid = x.indexrelid JOIN relations t ON t.oid = x.indrelid
    UNION ALL
    SELECT 'sequence', s.schema, s.name, ARRAY(
        SELECT t.qualified FROM pg_depend d JOIN relations t ON t.oid = d.refobjid
        WHERE d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
    ) FROM relations s WHERE s.relkind = 'S'
    UNION ALL
    SELECT 'type', n.nspname::text, t.typname::text, ARRAY(
        SELECT DISTINCT r.qualified FROM pg_attribute a JOIN relations r ON r.oid = a.attrelid JOIN pg_type col ON col.oid = a.atttypid
        WHERE a.attnum > 0 AND NOT a.attisdropped AND r.relkind IN ('r', 'p')
          AND (col.oid = t.oid OR (col.typcategory = 'A' AND col.typelem = t.oid))
    )
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typtype IN ('e', 'd', 'r') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
`;

const IDENT = String.raw`(?:"(?:[^"]|"")+"|\w+)`;
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;
const unquote = (name: string): string => name.startsWith("\"") ? name.slice(1, -1).replace(/""/g, "\"") : name.toLowerCase();
const partsOf = (qualified: string): string[] => (qualified.match(new RegExp(IDENT, "g")) ?? []).map(unquote);
const key = (...parts: string[]): string => JSON.stringify(parts);

const DROP_RE = new RegExp(String.raw`^DROP\s+(TABLE|INDEX|TYPE|DOMAIN|SEQUENCE|VIEW|MATERIALIZED\s+VIEW|FOREIGN\s+TABLE|SCHEMA)\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?(${QUALIFIED}(?:\s*,\s*${QUALIFIED})*)`, "i");
const ALTER_RE = new RegExp(String.raw`^ALTER\s+(TABLE|INDEX|TYPE|DOMAIN|SEQUENCE|VIEW|MATERIALIZED\s+VIEW|FOREIGN\s+TABLE|SCHEMA)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})`, "i");
const CREATE_INDEX_RE = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\b[\s\S]*?\sON\s+(?:ONLY\s+)?(${QUALIFIED})`, "i");
const CREATED_INDEX_RE = new RegExp(String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENT})`, "gi");
const CREATE_TYPE_RE = new RegExp(String.raw`\bCREATE\s+(?:TYPE|DOMAIN)\s+(${QUALIFIED})`, "gi");

/** The types `schema.sql` creates. */
function declaredTypes(desiredSql: string): Set<string> {
    return new Set([...desiredSql.matchAll(CREATE_TYPE_RE)].map(match => partsOf(match[1])).map(parts => key(parts.length > 1 ? parts[0] : "public", parts[parts.length - 1])));
}

/** The kind of catalogue object a statement's keyword names. */
const kindOf = (keyword: string): CatalogueObject["kind"] => {
    const word = keyword.toUpperCase();
    if (word === "INDEX") return "index";
    if (word === "SEQUENCE") return "sequence";
    return word === "TYPE" || word === "DOMAIN" ? "type" : "relation";
};

/**
 * Patterns for the types in the declared tables' schemas that no declared
 * table has a column of and `schema.sql` does not create: another
 * application's, or one left behind. Atlas would plan `DROP TYPE` for each.
 */
export function unusedTypeExcludes(objects: readonly CatalogueObject[], managed: readonly string[], desiredSql: string): string[] {
    const declared = declaredTypes(desiredSql);
    const schemas = new Set(managed.map(table => table.split(".")[0]));
    return objects
        .filter(object => object.kind === "type" && schemas.has(object.schema)
            && !object.tables.some(table => managed.includes(table)) && !declared.has(key(object.schema, object.name)))
        .map(object => atlasExcludePattern(object.schema, object.name));
}

/**
 * The declared tables and types whose name another kind of object has, which
 * Postgres allows once per schema: a table brings a type of its own name. That
 * object is excluded, by name, and Atlas would leave the declared one out of
 * its plan with it, without a word.
 */
export function takenNames(objects: readonly CatalogueObject[], managed: readonly string[], desiredSql: string): string[] {
    const declared = declaredTypes(desiredSql);
    const why = (what: string, { schema, name }: CatalogueObject, by: string): string => `The ${what} ${schema}.${name} cannot be made: the database has a ${by}.`;
    return objects.flatMap(object => {
        const isManaged = managed.includes(`${object.schema}.${object.name}`);
        if (object.kind === "type" && isManaged) return why("table", object, "type of that name, and a table brings a type of its own name");
        if (object.kind === "relation" && !isManaged && declared.has(key(object.schema, object.name))) return why("type", object, "table or view of that name, and that brings a type of its own name");
        return [];
    }).sort();
}

/**
 * The statements of `plan` that drop or change something no declared table is
 * or has: the ones a push must not run, whatever it was told to approve.
 *
 * An index is Corabase's by its name or by being declared: one made by hand on
 * a declared table is neither. See `getForeignIndexExcludes`.
 *
 * An object the catalogue does not know is one of them too, unless
 * `schema.sql` declares it. It appeared since it was read, or it is a kind
 * Corabase never asked Atlas for.
 */
export function outOfScopeStatements(
    statements: readonly string[],
    objects: readonly CatalogueObject[],
    managed: readonly string[],
    desiredSql: string
): string[] {
    const declared = declaredTypes(desiredSql);
    const indexes = new Set([...desiredSql.matchAll(CREATED_INDEX_RE)].map(match => unquote(match[1])));
    const schemas = new Set(managed.map(table => table.split(".")[0]));
    const known = new Map(objects.map(object => [key(object.kind, object.schema, object.name), object]));
    const owned = (keyword: string, qualified: string): boolean => {
        const parts = partsOf(qualified);
        if (keyword.toUpperCase() === "SCHEMA") return schemas.has(parts[0]);
        const [schema, name] = parts.length > 1 ? parts : ["public", parts[0]];
        const kind = kindOf(keyword);
        if (kind === "relation") return managed.includes(`${schema}.${name}`);
        if (kind === "index" && !isCorabaseIndexName(name) && !indexes.has(name)) return false;
        if (kind === "type" && declared.has(key(schema, name))) return true;
        return known.get(key(kind, schema, name))?.tables.some(table => managed.includes(table)) ?? false;
    };
    return statements.filter(statement => {
        const text = statement.trim();
        const drop = DROP_RE.exec(text);
        if (drop) return !(drop[2].match(new RegExp(QUALIFIED, "g")) ?? []).every(name => owned(drop[1], name));
        const alter = ALTER_RE.exec(text);
        if (alter) return !owned(alter[1], alter[2]);
        const index = CREATE_INDEX_RE.exec(text);
        return index ? !owned("TABLE", index[1]) : false;
    });
}
