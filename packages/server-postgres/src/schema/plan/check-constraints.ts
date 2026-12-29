/**
 * Declared validation, as Postgres `CHECK` constraints.
 *
 * ## What becomes a constraint
 *
 * A rule the API checks before a write (`.validate({ … })`) is also a CHECK
 * only where Postgres refuses exactly the values the API refuses — so a write
 * through any door (SQL run as the caller, a seed, `psql`, a field operation
 * the API cannot bound) meets the same rule, and no write the API accepts is
 * refused by the database instead:
 *
 * - **Whole-number columns** (`smallint`, `integer`, `bigint`, the serials):
 *   `min`, `max`, `moreThan`, `lessThan`, `positive`, `negative`. Integers are
 *   exact on both sides; a `bigint` bound beyond 2^53 is left to the API,
 *   whose numbers are doubles.
 * - **`text` and `varchar` columns**: `min`, `max` and `length`, measured in
 *   UTF-16 code units as JavaScript's `length` is, by
 *   `cora.utf16_length(text)` — Postgres's own `char_length` counts code
 *   points, and an emoji is two units and one point.
 * - **Postgres array columns**: `minItems`, `maxItems`, as
 *   `coalesce(array_length(x, 1), cardinality(x))`: the top-level length an
 *   array's JavaScript `length` is, 0 for an empty array (whose
 *   `array_length` is `NULL`), and `NULL` — no refusal — for a `NULL` column,
 *   which the API does not judge either.
 *
 * Left to the API, and why:
 *
 * - `matches`, `email`, `url`: a JavaScript regular expression and a Postgres
 *   one are different dialects, and the API's e-mail and URL tests are code.
 * - `real`, `doublePrecision`, `numeric` bounds: the API compares doubles and
 *   reads `"NaN"` as no number at all; Postgres compares exact decimals and
 *   stores `NaN` as larger than every number.
 * - temporal `min` / `max`: the API compares milliseconds and reads a time
 *   without an offset in the server's zone; Postgres keeps microseconds and
 *   reads it in the session's zone.
 * - `char(n)` lengths: Postgres pads the value with spaces.
 * - `uniqueItems`, `uniqueBy`, element rules, JSON documents: no single
 *   expression over the column says the same.
 * - `trim`, `lowercase`, `uppercase`: not a refusal.
 *
 * A table's `checks` (rules across columns) become a constraint each, compiled
 * by the policy compiler.
 *
 * ## Names and ownership
 *
 * `<table>_<column>_<rule>_check` and `<table>_<name>_check`: frozen derived
 * names, cut to Postgres's 63 bytes with a hash kept at the end when they are
 * longer. Each constraint carries a comment, `cora:check <expression>`, which
 * is how a constraint is known to be Corabase's and whether it still says
 * what the schema says: a changed bound replaces the constraint under the same
 * name, a removed rule drops it, and a CHECK without the comment is someone
 * else's and never touched.
 *
 * ## Existing rows
 *
 * Every constraint is added `NOT VALID`: Postgres holds new writes to it at
 * once and does not read the rows already there, so a row an earlier version
 * of the schema allowed never blocks the change. `VALIDATE CONSTRAINT` is a
 * separate, explicit step (`cora db push --validate-checks`), which reports
 * the rows that still break a rule instead of failing the push.
 *
 * Not created at boot: like a migration, it is a change a person runs
 * (`cora db push`, or the `checks.sql` a `cora db generate` appends).
 *
 * Pure module: no I/O.
 */
import { CORABASE_SCHEMA, type ColumnDescriptor, type CompiledTable, type TableCheck, type TableDescriptor } from "@corabase/types";
import { compilePolicyExpression, isIntegerFamilyType, policyTableFromDescriptor, tableCheckColumnKeys } from "@corabase/common";
import { toPostgresIdentifier, truncateToBytes } from "@corabase/utils";

import { atlasExcludePattern } from "../atlas-exclude";

/** The UTF-16 length function, qualified. A frozen derived name. */
export const UTF16_LENGTH_FN = `${CORABASE_SCHEMA}.utf16_length`;

/** What every owned constraint's comment starts with. */
export const CHECK_COMMENT_PREFIX = "cora:check ";

/** A column rule a constraint enforces, by the code the API reports it under. */
export type ColumnCheckRule =
    | "min" | "max" | "more_than" | "less_than" | "positive" | "negative"
    | "min_length" | "max_length" | "length"
    | "min_items" | "max_items";

/** One CHECK constraint the schema asks for. */
export interface CheckConstraintPlan {
    schema: string;
    /** Bare table name. */
    table: string;
    /** The table's slug, for messages. */
    slug: string;
    /** Frozen derived name. */
    name: string;
    /** The boolean expression, as written into `CHECK (…)`. */
    expression: string;
    /** The comment the constraint carries: {@link CHECK_COMMENT_PREFIX} and the expression. */
    comment: string;
    /** What it enforces, in the API's terms: the fields to name, the code, the message. */
    violation: { fields: string[]; code: string; message: string };
}

/** Postgres's largest exact double, past which a `bigint` bound is not exact in JavaScript. */
const EXACT_DOUBLE = Number.MAX_SAFE_INTEGER;

const quoteIdent = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
const quoteLiteral = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A 32-bit FNV-1a of `text`, as eight hex digits: the tail that keeps a cut name unique. */
function fnv1a(text: string): string {
    let hash = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(text)) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
}

/**
 * `<head>_check`, cut to 63 bytes. A name that fits is itself; a longer one
 * keeps as much of the head as fits before `_<hash>_check`, so two long
 * names that share a prefix never cut to the same one.
 */
export function checkConstraintName(head: string): string {
    const full = `${head}_check`;
    if (toPostgresIdentifier(full) === full) return full;
    const tail = `_${fnv1a(full)}_check`;
    return truncateToBytes(head, 63 - tail.length) + tail;
}

/** One column rule as a planned constraint. */
interface ColumnRule {
    rule: ColumnCheckRule;
    expression: string;
    message: string;
}

/** The rules of `column` Postgres can hold exactly, each as an expression and the API's message. */
function columnRules(column: ColumnDescriptor): ColumnRule[] {
    const validate = column.validate;
    if (!validate || column.generated !== undefined) return [];
    const key = column.key;
    const ref = quoteIdent(column.column);
    const out: ColumnRule[] = [];
    const type = column.type;

    if (isIntegerFamilyType(type)) {
        const exact = (bound: number): boolean =>
            Number.isFinite(bound) && (type.kind !== "bigint" && type.kind !== "bigserial" || Math.abs(bound) <= EXACT_DOUBLE);
        const bound = (rule: ColumnCheckRule, value: unknown, operator: string, message: string): void => {
            if (typeof value !== "number" || !exact(value)) return;
            out.push({ rule, expression: `${ref} ${operator} ${String(value)}`, message });
        };
        bound("min", validate.min, ">=", `'${key}' must be at least ${String(validate.min)}.`);
        bound("max", validate.max, "<=", `'${key}' must be at most ${String(validate.max)}.`);
        bound("more_than", validate.moreThan, ">", `'${key}' must be greater than ${String(validate.moreThan)}.`);
        bound("less_than", validate.lessThan, "<", `'${key}' must be less than ${String(validate.lessThan)}.`);
        if (validate.positive) out.push({ rule: "positive", expression: `${ref} > 0`, message: `'${key}' must be positive.` });
        if (validate.negative) out.push({ rule: "negative", expression: `${ref} < 0`, message: `'${key}' must be negative.` });
        return out;
    }

    if (type.kind === "text" || type.kind === "varchar") {
        const length = `${UTF16_LENGTH_FN}(${ref})`;
        const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
        if (count(validate.length)) {
            out.push({ rule: "length", expression: `${length} = ${validate.length}`, message: `'${key}' must be exactly ${plural(validate.length, "character")} long.` });
        }
        if (count(validate.min)) {
            out.push({ rule: "min_length", expression: `${length} >= ${validate.min}`, message: `'${key}' must be at least ${plural(validate.min, "character")} long.` });
        }
        if (count(validate.max)) {
            out.push({ rule: "max_length", expression: `${length} <= ${validate.max}`, message: `'${key}' must be at most ${plural(validate.max, "character")} long.` });
        }
        return out;
    }

    if (type.kind === "array") {
        const items = `coalesce(array_length(${ref}, 1), cardinality(${ref}))`;
        const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
        if (count(validate.minItems)) {
            out.push({ rule: "min_items", expression: `${items} >= ${validate.minItems}`, message: `'${key}' must have at least ${plural(validate.minItems, "item")}.` });
        }
        if (count(validate.maxItems)) {
            out.push({ rule: "max_items", expression: `${items} <= ${validate.maxItems}`, message: `'${key}' must have at most ${plural(validate.maxItems, "item")}.` });
        }
    }
    return out;
}

/** A table check's condition as SQL over the row, unqualified. */
function tableCheckExpression(check: TableCheck, table: TableDescriptor): string {
    // Compiled against the table with no name: `{column}` in raw SQL is then
    // the bare column, which is what a CHECK names (the policy compiler
    // qualifies it with the table for a policy's subqueries).
    const policyTable = { ...policyTableFromDescriptor(table), table: "" };
    return compilePolicyExpression(check.condition, policyTable);
}

const planned = new WeakMap<TableDescriptor, CheckConstraintPlan[]>();

/**
 * The CHECK constraints one table asks for, in declaration order: each
 * column's rules, then the table's `checks`. None for a view.
 */
export function planTableCheckConstraints(table: TableDescriptor): CheckConstraintPlan[] {
    const cached = planned.get(table);
    if (cached) return cached;
    const out: CheckConstraintPlan[] = [];
    if (table.kind !== "view") {
        const sources = new Map<string, string>();
        const plan = (head: string, expression: string, violation: CheckConstraintPlan["violation"], source: string): void => {
            // `<column>_<rule>` and a table check's name share one namespace:
            // the column rule `quantity` + `positive` and the check
            // `quantity_positive` are one constraint, and the second would
            // replace the first.
            const name = checkConstraintName(head);
            const taken = sources.get(name);
            if (taken !== undefined) {
                throw new Error(
                    `Table "${table.name}" derives the CHECK constraint "${name}" twice: from ${taken} and from ${source}. ` +
                    "Only one of them would be enforced. Rename the table check, or the column."
                );
            }
            sources.set(name, source);
            out.push({
                schema: table.schema || "public",
                table: table.table,
                slug: table.slug,
                name,
                expression,
                comment: CHECK_COMMENT_PREFIX + expression,
                violation
            });
        };
        for (const column of table.columns) {
            for (const rule of columnRules(column)) {
                plan(`${table.table}_${column.column}_${rule.rule}`, rule.expression, { fields: [column.key], code: rule.rule, message: rule.message },
                    `the \`${rule.rule}\` rule of column "${column.key}"`);
            }
        }
        for (const check of table.checks ?? []) {
            const fields = tableCheckColumnKeys(check);
            plan(`${table.table}_${check.name}`, tableCheckExpression(check, table), {
                fields,
                code: "check",
                message: check.message ?? `The row breaks the rule "${check.name}" of table '${table.slug}'${fields.length > 0 ? ` (${fields.map(f => `'${f}'`).join(", ")})` : ""}.`
            }, `the table check "${check.name}"`);
        }
    }
    planned.set(table, out);
    return out;
}

/** Every table's CHECK constraints, in table order. */
export function planCheckConstraints(tables: readonly TableDescriptor[]): CheckConstraintPlan[] {
    return tables.flatMap(planTableCheckConstraints);
}

/**
 * The constraints `migrations` (the directory's files, in order) already leave
 * as the schema declares them, as the `schema.table.object` patterns whose
 * drop is taken out of a new migration (`carved-out-migration.ts`). A changed
 * rule is not among them: its drop is what makes the migration that carries it.
 */
export function migratedCheckPatterns(tables: readonly CompiledTable[], migrations: string): string[] {
    return planCheckConstraints(tables.map(table => table.descriptor))
        .filter(check => {
            const comment = addCheckStatements(check)[1];
            const last = migrations.lastIndexOf(comment.slice(0, comment.indexOf(" IS ") + " IS ".length));
            return last !== -1 && migrations.startsWith(comment, last);
        })
        .map(check => atlasExcludePattern(check.schema, check.table, check.name));
}

/**
 * Every CHECK `migrations` add, as `schema.table.object` patterns. They add one
 * only where no other CHECK already holds the rule ({@link heldByAnotherSql}),
 * so the drop of one is written for a database that may not have it
 * (`dropIfPresent` in `carved-out-migration.ts`).
 */
export function ownedCheckPatterns(migrations: string): string[] {
    const name = "\"((?:[^\"]|\"\")*)\"";
    const comment = new RegExp(`COMMENT ON CONSTRAINT ${name} ON ${name}\\.${name} IS '${CHECK_COMMENT_PREFIX}`, "g");
    const unquoted = (quoted: string): string => quoted.replace(/""/g, "\"");
    return [...new Set([...migrations.matchAll(comment)].map(([, constraint, schema, table]) =>
        atlasExcludePattern(unquoted(schema), unquoted(table), unquoted(constraint))))];
}

/** The planned constraint of `table` named `name`, if the schema declares one: what a `23514` is mapped back by. */
export function checkConstraintNamed(table: TableDescriptor, name: string): CheckConstraintPlan | undefined {
    return planTableCheckConstraints(table).find(plan => plan.name === name);
}

/**
 * `cora.utf16_length(text)`: the length JavaScript's `String.length` reports
 * — one per code point, plus one for each above U+FFFF, which UTF-16 spells
 * as two units. `IMMUTABLE`, as a CHECK needs; `CREATE OR REPLACE`, so it is
 * replayed safely. Assumes a UTF-8 database, which Corabase creates.
 */
export const utf16LengthFunction = (): string =>
    `CREATE OR REPLACE FUNCTION ${UTF16_LENGTH_FN}(value text) RETURNS integer\n` +
    "LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$\n" +
    "    SELECT char_length(value) + char_length(regexp_replace(value, '[^\\U00010000-\\U0010FFFF]', '', 'g'))\n" +
    "$$;";

const qualified = (plan: Pick<CheckConstraintPlan, "schema" | "table">): string => `${quoteIdent(plan.schema)}.${quoteIdent(plan.table)}`;

/** `ADD CONSTRAINT … NOT VALID` and its comment. */
export function addCheckStatements(plan: CheckConstraintPlan): string[] {
    return [
        `ALTER TABLE ${qualified(plan)} ADD CONSTRAINT ${quoteIdent(plan.name)} CHECK (${plan.expression}) NOT VALID;`,
        `COMMENT ON CONSTRAINT ${quoteIdent(plan.name)} ON ${qualified(plan)} IS ${quoteLiteral(plan.comment)};`
    ];
}

/** `DROP CONSTRAINT` of an owned constraint. */
export function dropCheckStatement(constraint: Pick<CheckConstraintPlan, "schema" | "table" | "name">): string {
    return `ALTER TABLE ${qualified(constraint)} DROP CONSTRAINT ${quoteIdent(constraint.name)};`;
}

/** `VALIDATE CONSTRAINT`: reads every row, holding no lock that blocks writes. */
export function validateCheckStatement(constraint: Pick<CheckConstraintPlan, "schema" | "table" | "name">): string {
    return `ALTER TABLE ${qualified(constraint)} VALIDATE CONSTRAINT ${quoteIdent(constraint.name)};`;
}

/** How many rows of the table break the constraint now. */
export function countViolatorsStatement(plan: Pick<CheckConstraintPlan, "schema" | "table" | "expression">): string {
    return `SELECT count(*)::int AS n FROM ${qualified(plan)} WHERE NOT (${plan.expression});`;
}

/** A CHECK constraint as the catalogue holds it. */
export interface ExistingCheckConstraint {
    schema: string;
    table: string;
    name: string;
    /** Its comment, or `null`. */
    comment: string | null;
    /** `false` while it is `NOT VALID`. */
    validated: boolean;
    /** `pg_get_constraintdef`: `CHECK ((quantity > 0))`. */
    definition?: string;
}

/** Every CHECK constraint on an ordinary or partitioned table outside the system schemas. */
export const EXISTING_CHECKS_SQL = `
    SELECT n.nspname AS "schema",
           t.relname AS "table",
           c.conname AS "name",
           obj_description(c.oid, 'pg_constraint') AS "comment",
           c.convalidated AS "validated",
           pg_get_constraintdef(c.oid) AS "definition"
    FROM pg_constraint c
    JOIN pg_class t     ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.contype = 'c'
      AND t.relkind IN ('r', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
`;

/** One change the plan makes to a database's CHECK constraints. */
export type CheckConstraintAction =
    | { kind: "add"; plan: CheckConstraintPlan; statements: string[] }
    | { kind: "replace"; plan: CheckConstraintPlan; statements: string[] }
    | { kind: "drop"; constraint: ExistingCheckConstraint; statements: string[] }
    /** A CHECK of that name that is not Corabase's: left alone, and reported. */
    | { kind: "conflict"; plan: CheckConstraintPlan; statements: [] };

const isOwned = (constraint: ExistingCheckConstraint): boolean =>
    constraint.comment !== null && constraint.comment.startsWith(CHECK_COMMENT_PREFIX);

/**
 * What a condition says, clause by clause, whoever wrote it down: no quotes,
 * parentheses, casts or spaces, and one name for a text's length, for the two
 * count alike but beyond U+FFFF. Empty for one with an OR, a NOT or a CASE,
 * where the parentheses are part of the meaning. With `whole`, over whole
 * numbers, where `> 3` is `>= 4`.
 */
function clausesOf(condition: string, whole: boolean): string[] {
    const plain = condition.replace(/^CHECK\b/i, "").replace(/\bNOT VALID$/i, "").replace(/'(-?\d+)'/g, "$1");
    if (/'|\b(?:OR|NOT|CASE)\b/i.test(plain)) return [];
    return plain.split(/\sAND\s/i).map(clause => clause
        .replace(/::[a-z ]+(?:\(\d+(?:,\d+)?\))?/gi, "")
        .replace(/[()"\s]/g, " ")
        .replace(/\b(?:cora\.utf16_length|char_length|character_length|length)\b/g, "length")
        .replace(/\s+/g, " ").trim()
        .replace(/ ([<>]) (-?\d+)$/, (said, operator: string, bound: string) =>
            whole ? ` ${operator}= ${operator === ">" ? Number(bound) + 1 : Number(bound) - 1}` : said));
}

/** Whether a CHECK somebody else put on the table already holds what `plan` asks. */
function heldByAnother(plan: CheckConstraintPlan, existing: readonly ExistingCheckConstraint[]): boolean {
    // A column's own rule is over a whole number: the value, or how long it is.
    const whole = plan.violation.code !== "check";
    const wanted = clausesOf(plan.expression, whole);
    return wanted.length > 0 && existing.some(constraint => constraint.schema === plan.schema && constraint.table === plan.table
        && !isOwned(constraint) && constraint.definition !== undefined
        && wanted.every(clause => clausesOf(constraint.definition ?? "", whole).includes(clause)));
}

/** {@link heldByAnother} as a condition a migration asks of the catalogue itself, or `null` where it is never so. */
function heldByAnotherSql(plan: CheckConstraintPlan): string | null {
    const wanted = clausesOf(plan.expression, false);
    if (wanted.length === 0) return null;
    // Over whole numbers `> 3` is `>= 4`: either spelling of a bound will do.
    const spellings = (clause: string): string[] => {
        const bound = plan.violation.code === "check" ? null : / ([<>])(=?) (-?\d+)$/.exec(clause);
        if (!bound) return [clause];
        const [said, operator, orEqual, value] = bound;
        const step = (operator === ">") === (orEqual === "") ? 1 : -1;
        return [clause, `${clause.slice(0, -said.length)} ${operator}${orEqual ? "" : "="} ${Number(value) + step}`];
    };
    const has = (clause: string): string => `clauses && ARRAY[${spellings(clause).map(quoteLiteral).join(", ")}]`;
    // The steps of `clausesOf`, one for one.
    return `EXISTS (
        SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(pg_get_constraintdef(c.oid),
            '^CHECK\\y', ''), '\\yNOT VALID$', ''), '''(-?\\d+)''', '\\1', 'g') AS plain) d
        CROSS JOIN LATERAL (SELECT array_agg(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(clause,
            '::[a-z ]+(\\(\\d+(,\\d+)?\\))?', '', 'gi'), '[()"\\s]', ' ', 'g'),
            '\\y(cora\\.utf16_length|char_length|character_length|length)\\y', 'length', 'g'), '\\s+', ' ', 'g'))) AS clauses
            FROM regexp_split_to_table(d.plain, '\\sAND\\s', 'i') clause) s
        WHERE c.contype = 'c' AND n.nspname = ${quoteLiteral(plan.schema)} AND t.relname = ${quoteLiteral(plan.table)}
          AND coalesce(obj_description(c.oid, 'pg_constraint'), '') NOT LIKE ${quoteLiteral(`${CHECK_COMMENT_PREFIX}%`)}
          AND d.plain !~* '''|\\y(OR|NOT|CASE)\\y'
          AND ${wanted.map(has).join(" AND ")})`;
}

/**
 * What brings `existing` to `plans`: add the missing, replace the owned ones
 * whose expression changed, drop the owned ones nothing declares on a table
 * the schema declares (`tables`, `schema.table`). Empty when the database
 * already says what the schema says.
 */
export function planCheckConstraintActions(
    plans: readonly CheckConstraintPlan[],
    existing: readonly ExistingCheckConstraint[],
    tables: readonly { schema: string; table: string }[]
): CheckConstraintAction[] {
    const key = (c: { schema: string; table: string; name: string }): string => `${c.schema}.${c.table}.${c.name}`;
    const byKey = new Map(existing.map(constraint => [key(constraint), constraint]));
    const actions: CheckConstraintAction[] = [];
    const wanted = new Set<string>();
    for (const plan of plans) {
        wanted.add(key(plan));
        const found = byKey.get(key(plan));
        if (!found) {
            // The database an adopted schema was read from: its own CHECK is
            // where the rule came from.
            if (heldByAnother(plan, existing)) continue;
            actions.push({ kind: "add", plan, statements: addCheckStatements(plan) });
        } else if (!isOwned(found)) {
            actions.push({ kind: "conflict", plan, statements: [] });
        } else if (found.comment !== plan.comment) {
            actions.push({ kind: "replace", plan, statements: [dropCheckStatement(plan), ...addCheckStatements(plan)] });
        }
    }
    const declared = new Set(tables.map(t => `${t.schema}.${t.table}`));
    for (const constraint of existing) {
        if (!isOwned(constraint) || wanted.has(key(constraint))) continue;
        if (!declared.has(`${constraint.schema}.${constraint.table}`)) continue;
        actions.push({ kind: "drop", constraint, statements: [dropCheckStatement(constraint)] });
    }
    return actions;
}

/** The owned constraints still `NOT VALID`, among the planned ones. */
export function unvalidatedChecks(plans: readonly CheckConstraintPlan[], existing: readonly ExistingCheckConstraint[]): CheckConstraintPlan[] {
    const pending = new Set(existing.filter(c => isOwned(c) && !c.validated).map(c => `${c.schema}.${c.table}.${c.name}`));
    return plans.filter(plan => pending.has(`${plan.schema}.${plan.table}.${plan.name}`));
}

/**
 * The same changes as {@link planCheckConstraintActions}, as SQL that reads
 * the catalogue itself — what a migration carries, since it runs against a
 * database nobody can inspect when it is written. Replaying it is a no-op.
 * Empty when no table declares a constraint.
 */
export function renderCheckConstraintsDdl(plans: readonly CheckConstraintPlan[], tables: readonly { schema: string; table: string }[]): string {
    if (plans.length === 0) return "";
    const lookup = (schema: string, table: string, name: string): string =>
        "SELECT obj_description(c.oid, 'pg_constraint') FROM pg_constraint c " +
        "JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace " +
        `WHERE c.contype = 'c' AND n.nspname = ${quoteLiteral(schema)} AND t.relname = ${quoteLiteral(table)} AND c.conname = ${quoteLiteral(name)}`;
    const blocks: string[] = [
        "-- This file is auto-generated by the Corabase DDL generator. Do not edit it.",
        "-- Declared validation as CHECK constraints, added NOT VALID: rows already",
        "-- stored are not read. `cora db push --validate-checks` validates them.",
        "",
        `CREATE SCHEMA IF NOT EXISTS ${CORABASE_SCHEMA};`,
        utf16LengthFunction(),
        ""
    ];
    for (const plan of plans) {
        const [add, comment] = addCheckStatements(plan);
        const held = heldByAnotherSql(plan);
        blocks.push(
            `DO $cora_check$`,
            "DECLARE",
            "    found text;",
            "    present boolean;",
            "BEGIN",
            `    SELECT EXISTS (${lookup(plan.schema, plan.table, plan.name)}) INTO present;`,
            `    found := (${lookup(plan.schema, plan.table, plan.name)});`,
            `    IF present AND found IS NOT DISTINCT FROM ${quoteLiteral(plan.comment)} THEN RETURN; END IF;`,
            `    IF present AND found LIKE ${quoteLiteral(`${CHECK_COMMENT_PREFIX}%`)} THEN`,
            `        ${dropCheckStatement(plan)}`,
            "    ELSIF present THEN",
            `        RAISE NOTICE 'A CHECK named % on % is not Corabase''s; left as it is.', ${quoteLiteral(plan.name)}, ${quoteLiteral(`${plan.schema}.${plan.table}`)};`,
            "        RETURN;",
            ...(held ? [
                "    -- The database this schema was read from may hold the rule itself.",
                `    ELSIF ${held} THEN`,
                "        RETURN;"
            ] : []),
            "    END IF;",
            `    ${add}`,
            `    ${comment}`,
            "END",
            "$cora_check$;",
            ""
        );
    }
    const declared = tables.map(t => quoteLiteral(`${t.schema}.${t.table}`));
    const names = plans.map(p => quoteLiteral(`${p.schema}.${p.table}.${p.name}`));
    blocks.push(
        "-- Owned constraints no rule declares any more, on the declared tables.",
        "DO $cora_check$",
        "DECLARE",
        "    stale record;",
        "BEGIN",
        "    FOR stale IN",
        "        SELECT n.nspname AS s, t.relname AS r, c.conname AS c FROM pg_constraint c",
        "        JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace",
        "        WHERE c.contype = 'c'",
        `          AND obj_description(c.oid, 'pg_constraint') LIKE ${quoteLiteral(`${CHECK_COMMENT_PREFIX}%`)}`,
        `          AND (n.nspname || '.' || t.relname) = ANY (ARRAY[${declared.join(", ")}]::text[])`,
        `          AND NOT ((n.nspname || '.' || t.relname || '.' || c.conname) = ANY (ARRAY[${names.join(", ")}]::text[]))`,
        "    LOOP",
        "        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', stale.s, stale.r, stale.c);",
        "    END LOOP;",
        "END",
        "$cora_check$;",
        ""
    );
    return blocks.join("\n");
}

/** The tables a descriptor list declares, as `{ schema, table }`: the scope a removed rule's constraint is dropped in. */
export function checkDeclaredTables(tables: readonly TableDescriptor[]): { schema: string; table: string }[] {
    return tables.filter(table => table.kind !== "view").map(table => ({ schema: table.schema || "public", table: table.table }));
}

/** `checks.sql`: the constraints as SQL a migration replays safely. Empty when no table declares one. */
export function generatePostgresChecksDdl(tables: readonly CompiledTable[]): string {
    const descriptors = tables.map(table => table.descriptor);
    return renderCheckConstraintsDdl(planCheckConstraints(descriptors), checkDeclaredTables(descriptors));
}
