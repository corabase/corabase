/**
 * The constraints a table cannot declare, and how `db push` keeps Atlas
 * from dropping them.
 *
 * `db push` is declarative: Atlas makes each managed table match `schema.sql`,
 * and anything on the table that `schema.sql` does not mention is planned as a
 * drop. The collection model declares a table's primary key, its columns'
 * `NOT NULL`, one-column `UNIQUE` and foreign keys, and nothing else. So a hand-written
 * `CHECK (total >= 0)` — or one an adopted database arrived with, which
 * `schema introspect` reads as `validation.min: 0` — was dropped by the first
 * push, in the same `ALTER TABLE` as whatever else the push changed, with no
 * prompt. From then on the database accepted every row the constraint used to
 * refuse, while the form still enforced the rule and so hid that it had gone.
 *
 * EXCLUDE constraints are the same case: Atlas inspects them and plans their
 * drop the same way. Triggers and functions are not: Atlas's free tier does
 * not inspect either, so it never plans a drop for one. Measured on the pinned
 * atlas 1.2.3 against PG 18; `introspect-check-constraints-e2e` pins all four.
 *
 * Ownership, as with indexes (`getForeignIndexExcludes` in `cli-helpers.ts`)
 * and policies: a constraint the desired state declares is
 * Atlas's to manage, and every other CHECK or EXCLUDE is somebody else's and is
 * kept out of the plan with `--exclude`. Today the desired state declares
 * neither kind, so every one is kept. A rule nobody wants any more is dropped
 * by hand (`ALTER TABLE … DROP CONSTRAINT …`), which is the only statement that
 * can say so.
 *
 * UNIQUE is half declarable: `.unique()` states one over a single column. So one
 * over several columns is always kept, like a composite foreign key, and one
 * over a column the desired state does not call unique is kept unless it has the
 * name Postgres gives `.unique()` (`<table>_<column>_key`): that one was
 * declared and is not any more, so it is dropped, and the drop is confirmed.
 *
 * Side-effect free, so it is unit-tested without Atlas or a database.
 */

import { CORABASE_SCHEMA } from "@corabase/types";

import { atlasExcludePattern } from "./atlas-exclude";

/** A constraint kind the collection model has no way to declare. */
export type UndeclarableConstraintKind = "check" | "exclude";

/**
 * A CHECK or EXCLUDE constraint, or a foreign key, as the database holds it
 * now.
 *
 * A foreign key over several columns is undeclarable too: a relation holds one
 * column, so no table definition can state it, and it is kept out of the plan
 * like a CHECK. That is the composite key `schema introspect` lists under "not
 * carried over" with the SQL to recreate it; a push that then dropped it made
 * that advice undo itself. So is one to a column that is not the other table's
 * primary key. Any other one-column foreign key is a relation's, so it
 * stays Atlas's to manage (removing the relation drops it), and a push that
 * drops one prompts, as a dropped CHECK does.
 */
export interface ExistingConstraint {
    schema: string;
    table: string;
    name: string;
    kind: UndeclarableConstraintKind | "foreign key" | "unique";
    /** How many columns a foreign key or a UNIQUE spans. Absent on rows read before it was asked. */
    columns?: number;
    /** The one column of a UNIQUE over one. */
    column?: string | null;
    /** A UNIQUE exactly as `.unique()` writes it: not deferrable, no INCLUDE, NULLs distinct. */
    plain?: boolean | null;
    /**
     * A foreign key to a column that is not the other table's primary key
     * (`REFERENCES customers (code)`). A relation points at the primary key, so
     * no definition can state it.
     */
    offKey?: boolean | null;
    /** The table a foreign key points at, when it is in another schema. */
    target?: { schema: string; table: string } | null;
}

/**
 * Every CHECK, EXCLUDE, UNIQUE and foreign key constraint on an ordinary or
 * partitioned table outside the system schemas.
 *
 * A primary key (`p`) and, from PG 18, a catalogued `NOT NULL` (`n`) are what a
 * table declares, so Atlas keeps managing them.
 */
export const UNDECLARABLE_CONSTRAINTS_SQL = `
    SELECT n.nspname AS "schema",
           c.relname AS "table",
           con.conname AS "name",
           CASE con.contype WHEN 'c' THEN 'check' WHEN 'f' THEN 'foreign key' WHEN 'u' THEN 'unique' ELSE 'exclude' END AS "kind",
           coalesce(array_length(con.conkey, 1), 0)::int AS "columns",
           CASE WHEN con.contype = 'u' AND array_length(con.conkey, 1) = 1 THEN a.attname END AS "column",
           CASE WHEN con.contype = 'u' THEN pg_get_constraintdef(con.oid) = 'UNIQUE (' || quote_ident(a.attname) || ')' END AS "plain",
           con.contype = 'f' AND NOT EXISTS (SELECT 1 FROM pg_constraint pk
               WHERE pk.conrelid = con.confrelid AND pk.contype = 'p' AND pk.conkey = con.confkey) AS "offKey",
           (SELECT json_build_object('schema', tn.nspname, 'table', tc.relname) FROM pg_class tc JOIN pg_namespace tn ON tn.oid = tc.relnamespace
            WHERE tc.oid = con.confrelid AND tn.oid <> n.oid) AS "target"
    FROM pg_constraint con
    JOIN pg_class c     ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = con.conkey[1]
    WHERE con.contype IN ('c', 'x', 'f', 'u')
      AND c.relkind IN ('r', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg\\_%'
`;

const DECLARED_CONSTRAINT_RE = /\bCONSTRAINT\s+"((?:[^"]|"")+)"\s+(?:CHECK|EXCLUDE)\b/gi;

/**
 * The CHECK and EXCLUDE constraint names a desired state (`schema.sql`)
 * declares — Atlas's to manage, and so never excluded.
 */
export function declaredConstraintNames(desiredSql: string): Set<string> {
    const names = new Set<string>();
    for (const match of desiredSql.matchAll(DECLARED_CONSTRAINT_RE)) {
        names.add(match[1].replace(/""/g, "\""));
    }
    return names;
}

const CREATE_TABLE_RE = /^CREATE TABLE (?:IF NOT EXISTS )?"((?:[^"]|"")+)"\."((?:[^"]|"")+)" \(\n([\s\S]*?)\n\);/gm;
const UNIQUE_COLUMN_RE = /^\s*"((?:[^"]|"")+)" .*\bUNIQUE\b/gm;

const key = (...parts: string[]): string => JSON.stringify(parts);
const unquoted = (name: string): string => name.replace(/""/g, "\"");

/** The columns `schema.sql` makes `UNIQUE`, by schema, table and column. */
function declaredUniqueColumns(desiredSql: string): Set<string> {
    const found = new Set<string>();
    for (const [, schema, table, body] of desiredSql.matchAll(CREATE_TABLE_RE)) {
        for (const [, column] of body.matchAll(UNIQUE_COLUMN_RE)) found.add(key(unquoted(schema), unquoted(table), unquoted(column)));
    }
    return found;
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;
const cutTo = (text: string, limit: number): string => {
    let cut = text;
    while (bytes(cut) > limit) cut = [...cut].slice(0, -1).join("");
    return cut;
};

/**
 * Whether Postgres would have picked `name` for an inline `UNIQUE` on `column`:
 * `<table>_<column>_key`, the longer of the two cut until it fits 63 bytes
 * (`makeObjectName`), with a number after it when the name was taken.
 */
export function isAutomaticUniqueName(name: string, table: string, column: string): boolean {
    let [first, second] = [bytes(table), bytes(column)];
    while (first + second > 63 - "__key".length) {
        if (first > second) first--;
        else second--;
    }
    const automatic = `${cutTo(table, first)}_${cutTo(column, second)}_key`;
    return name.startsWith(automatic) && /^\d*$/.test(name.slice(automatic.length));
}

/**
 * Whether a UNIQUE stays out of the plan. One under a name of its own on a
 * column the schema calls `.unique()` goes to Atlas, which replaces it with the
 * declared one, unless it says more than that one would (deferrable, NULLs not
 * distinct) or the declared one is there already.
 */
function keepsUnique(constraint: ExistingConstraint, existing: readonly ExistingConstraint[], declared: ReadonlySet<string>): boolean {
    const { schema, table, column } = constraint;
    if (!column) return true;
    // `.unique()` never wrote one that says more, whatever its name.
    if (constraint.plain === false) return true;
    if (isAutomaticUniqueName(constraint.name, table, column)) return false;
    if (!declared.has(key(schema, table, column))) return true;
    return existing.some(other => other.kind === "unique" && other.schema === schema && other.table === table
        && other.column === column && isAutomaticUniqueName(other.name, table, column));
}

/**
 * The `--exclude` patterns that keep Atlas from dropping the CHECK, EXCLUDE and
 * UNIQUE constraints the desired state does not declare. Three-part
 * `schema.table.constraint`, which is what Atlas matches a constraint by: a
 * two-part pattern reads as a table, matches nothing, and reports no error.
 */
export function undeclaredConstraintExcludes(
    existing: readonly ExistingConstraint[],
    desiredSql: string
): string[] {
    const declared = declaredConstraintNames(desiredSql);
    const uniqueColumns = declaredUniqueColumns(desiredSql);
    // No relation of these tables is to a table they do not declare, save the
    // users table, which is Corabase's: such a key is somebody else's.
    const undeclaredTarget = ({ target }: ExistingConstraint): boolean => target != null && target.schema !== CORABASE_SCHEMA
        && !desiredSql.includes(`REFERENCES "${target.schema}"."${target.table}"`)
        && !desiredSql.includes(`CREATE TABLE "${target.schema}"."${target.table}"`);
    return existing
        .filter(constraint => constraint.kind === "unique"
            ? keepsUnique(constraint, existing, uniqueColumns)
            : (constraint.kind !== "foreign key" || (constraint.columns ?? 1) > 1 || constraint.offKey === true || undeclaredTarget(constraint)) && !declared.has(constraint.name))
        .map(constraint => atlasExcludePattern(constraint.schema, constraint.table, constraint.name));
}
