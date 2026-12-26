/**
 * Pure helpers that classify an Atlas declarative-apply plan as destructive
 * or not, and decide what `cora db push` should do about it.
 *
 * `db push` runs `atlas schema apply` to make the live database match the
 * generated `schema.sql`. Removing a collection field compiles to
 * `DROP COLUMN`; renaming compiles to drop-then-add — either destroys data.
 * We first run the apply with `--dry-run` to obtain the planned SQL, scan it
 * here, and refuse to auto-approve anything destructive without an explicit
 * opt-in.
 *
 * A type change is a destructive plan that names no DROP. `ALTER COLUMN
 * "price" TYPE integer` rounds every 19.99 to 20, and `TYPE date` throws away
 * every timestamp's time of day, in a statement that reads like a routine
 * alter. So a type change is gated too, unless it is a widening every value
 * survives unchanged — which needs the column's current type, read from the
 * catalogue by the caller.
 *
 * A primary key change names no DROP of data either: `DROP CONSTRAINT
 * "<table>_pkey", ADD PRIMARY KEY ("id", "locale")` keeps every value and
 * gives every row a new address. It is gated like a drop.
 *
 * So is the drop of a CHECK or EXCLUDE constraint. It keeps every row and
 * stops refusing the ones the rule was there to refuse. `db push` keeps Atlas
 * away from those constraints (`schema/undeclarable-constraints.ts`), so a plan
 * that still drops one is a pattern that missed, and the gate is the second
 * line. Which constraints those are is read from the catalogue by the caller.
 *
 * Everything in this file is side-effect free so it can be unit-tested
 * without Atlas or a database.
 */

import { readSql, withoutSpans } from "../utils/sql-lexer";
import type { ExistingConstraint } from "./undeclarable-constraints";

/**
 * SQL fragments that destroy data or data-bearing objects. Matched
 * case-insensitively against each statement of the plan. `IF EXISTS` /
 * whitespace variations are tolerated by the regexes below.
 */
const DESTRUCTIVE_PATTERNS: { label: string; re: RegExp }[] = [
    { label: "DROP TABLE", re: /\bDROP\s+TABLE\b/i },
    { label: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
    { label: "DROP SCHEMA", re: /\bDROP\s+SCHEMA\b/i },
    { label: "DROP VIEW", re: /\bDROP\s+(MATERIALIZED\s+)?VIEW\b/i },
    { label: "DROP TYPE", re: /\bDROP\s+TYPE\b/i },
    { label: "TRUNCATE", re: /\bTRUNCATE\b/i }
];

/**
 * The blocks `db generate` writes into a migration beside what Atlas planned.
 * Each names a `DROP` in the statements it may run, of a view or a policy it
 * writes again or of its own notes, and none loses a row: read as destructive,
 * they made `cora db migrate --refuse-destructive` refuse a migration that only
 * widened a column, or any migration of a project with a view.
 */
const OWN_BLOCK_RE = /^DO \$cora_(?:views|release|restore|finish|sequence)\$/;

/** A statement whose strings are values: a default, a comment, a label. One that can run a string is not here. */
const STRINGS_ARE_VALUES_RE = /^(?:ALTER|COMMENT|INSERT|CREATE(?!\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b))\b/i;

/** What of `statement` can name an operation: a default that says "drop table 5 off" drops nothing. */
const wordsOf = (statement: string): string =>
    withoutSpans(statement, STRINGS_ARE_VALUES_RE.test(statement) ? ["string", "quoted-identifier", "line-comment", "block-comment"] : []);

/**
 * Split a SQL script into individual statements, without its comments. Read
 * as Postgres reads it: a `;` or a line of dashes inside a literal is part of
 * the statement, so a multi-line default never hides what follows it.
 */
export function splitSqlStatements(sql: string): string[] {
    const statements: string[] = [];
    let current = "";
    for (const { kind, start, end } of readSql(sql).spans) {
        const text = sql.slice(start, end);
        if (kind === "line-comment" || kind === "block-comment") {
            current += " ";
        } else if (kind === "code") {
            const [first, ...rest] = text.split(";");
            current += first;
            for (const part of rest) {
                statements.push(current);
                current = part;
            }
        } else {
            current += text;
        }
    }
    statements.push(current);
    return statements.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** `->`, the marker Atlas prints in front of the first line of every statement. */
const PLAN_MARKER_RE = /^\s*->\s?/;
/** `-------`, both the rule between sections and the one above a summary. */
const PLAN_RULE_RE = /^\s*-{5,}\s*$/;
/** `Planning migration statements (3 in total):` — and the count it announces. */
const PLAN_HEADING_RE = /^Planning migration statements \((\d+) in total\):/m;
/**
 * What Atlas prints, and nothing else, when there is nothing to plan — from
 * `schema apply`, or from `migrate apply` with no file pending.
 */
const PLAN_SYNCED_RE = /^\s*(?:Schema is synced, no changes to be made|No migration files to execute)\s*$/;

/** What {@link readPlan} could make of a plan. */
interface ReadPlan {
    statements: string[];
    /** The `(N in total)` Atlas announced, when its report said one. */
    announced?: number;
}

/**
 * Read the statements out of whatever Atlas printed.
 *
 * `atlas schema apply --dry-run` does not print SQL. It prints a report, and
 * the same statements appear in it twice:
 *
 *     Planning migration statements (2 in total):
 *
 *       -- modify "people" table:
 *         -> ALTER TABLE "public"."people" ALTER COLUMN "rating" TYPE numeric(4,1);
 *       -- create "notes" table:
 *         -> CREATE TABLE "public"."notes" (
 *              "body" text NULL DEFAULT 'a;b',
 *              …
 *            );
 *
 *     -------------------------------------------
 *
 *     Analyzing planned statements (2 in total):
 *       …
 *     Running dry-run migration (2 statements in total):
 *       -- modify "people" table
 *         -> ALTER TABLE …;          ← the same statement, again
 *       -- ok (19µs)
 *
 * Splitting that on `;` is how the push gate went blind: the heading has no
 * `;` and does not start with `--`, so it became the first line of the first
 * statement, and an `ALTER TABLE` parse anchored at the start of a statement
 * read nothing — every narrowing type change applied without a prompt. Reading
 * both sections was a second bug, counting every destructive statement twice.
 *
 * So the report is read as a report: a statement is a `->` line and the lines
 * indented under it, up to the next `--` heading, `->`, blank line or rule
 * outside a literal (a default of several lines may hold any of them); only
 * the first section that holds a `->` is read; and `;` plays no part, because
 * a default like `'a;b'` contains one.
 *
 * Plain SQL — a migration file, or an Atlas that printed SQL — has no `->`
 * and is split the old way.
 */
function readPlan(plan: string): ReadPlan {
    if (PLAN_SYNCED_RE.test(plan)) return { statements: [] };
    const lines = plan.split(/\r?\n/);
    const heading = PLAN_HEADING_RE.exec(plan);
    const marker = lines.findIndex(line => PLAN_MARKER_RE.test(line));
    // Without Atlas's heading, an arrow inside a literal is plain SQL's own.
    if (marker === -1 || (!heading && readSql(lines.slice(0, marker).join("\n")).doubt)) {
        return { statements: splitSqlStatements(plan) };
    }

    const statements: string[] = [];
    let current: string[] | null = null;
    let indent = "";
    const flush = () => {
        if (current) statements.push(current.join("\n").trim().replace(/;\s*$/, "").trimEnd());
        current = null;
    };

    // Atlas indents every later line of a statement to its first, inside a
    // literal too: taken off, because `db push` runs what this reads.
    const dedent = (line: string): string => line.startsWith(indent) ? line.slice(indent.length) : line;

    for (const line of lines) {
        // Inside a literal nothing is a marker: a default of several lines may
        // hold a blank one, a rule or an arrow, and a DROP after it.
        if (current && readSql(current.join("\n")).doubt) {
            current.push(dedent(line));
            continue;
        }
        if (PLAN_MARKER_RE.test(line)) {
            flush();
            current = [line.replace(PLAN_MARKER_RE, "")];
            indent = " ".repeat(line.length - current[0].length);
            continue;
        }
        // A section heading sits in column 0 and is neither a marker nor a
        // `--` line; the rule between sections is dashes. Either one after a
        // statement has been read means the plan is over and what follows is
        // Atlas re-printing it.
        const sectionEnds = PLAN_RULE_RE.test(line) || (/^\S/.test(line) && !line.startsWith("--"));
        if (sectionEnds) {
            flush();
            if (statements.length > 0) break;
            continue;
        }
        if (!current) continue;
        if (line.trim() === "" || line.trim().startsWith("--")) {
            flush();
            continue;
        }
        current.push(dedent(line));
    }
    flush();

    return { statements, announced: heading ? Number(heading[1]) : undefined };
}

/**
 * The statements of an Atlas plan, each exactly once, without Atlas's
 * rendering and without the trailing `;`. See {@link readPlan} for the shape
 * it reads; `test/fixtures/atlas-dry-run/` holds real captures of it.
 */
export function extractPlanStatements(plan: string): string[] {
    return readPlan(plan).statements;
}

/**
 * `plan` with what Corabase changes in it: `without` some of Atlas's
 * statements, and `add`ing its own after them, in the shape {@link readPlan}
 * reads. A plan that could not be read in full stays as it is, for the gate to
 * say so.
 */
export function amendPlan(plan: string, { without = [], add = [] }: { without?: readonly string[]; add?: readonly string[] }): string {
    const read = readPlan(plan);
    if ((without.length === 0 && add.length === 0) || (read.announced !== undefined && read.announced !== read.statements.length)) return plan;
    const all = [...read.statements.filter(statement => !without.includes(statement)), ...add];
    if (all.length === 0) return "Schema is synced, no changes to be made\n";
    return [
        `Planning migration statements (${all.length} in total):`,
        "",
        ...all.map(statement => `    -> ${statement.split("\n").join("\n       ")};`),
        ""
    ].join("\n");
}

/**
 * Whether Atlas answered the dry-run with "Schema is synced" and nothing else.
 *
 * Positive evidence only: an empty or unreadable report also yields no
 * statements, and is not the same answer.
 */
export function isSyncedPlan(plan: string): boolean {
    return PLAN_SYNCED_RE.test(plan);
}

export interface DestructiveStatement {
    /** The offending statement (trimmed, without the trailing `;`). */
    statement: string;
    /** Which destructive operation it was flagged for, e.g. "DROP COLUMN". */
    kind: string;
    /**
     * What in the statement loses data, when the kind alone does not say:
     * for `ALTER COLUMN TYPE`, each lossy column with its old and new type.
     */
    detail?: string;
}

/** A column as the database has it now, with its type as `format_type` spells it. */
export interface ExistingColumnType {
    schema: string;
    table: string;
    column: string;
    /** e.g. `character varying(255)`, `numeric(10,2)`, `timestamp with time zone`. */
    type: string;
}

/**
 * Every column of every ordinary table outside the system schemas, with its
 * type. What {@link detectDestructiveStatements} compares a planned type
 * change against; `format_type` because it carries the modifier (`(255)`,
 * `(10,2)`) that decides whether a change widens or narrows.
 */
export const COLUMN_TYPES_SQL = `
    SELECT n.nspname AS "schema",
           c.relname AS "table",
           a.attname AS "column",
           format_type(a.atttypid, a.atttypmod) AS "type"
    FROM pg_attribute a
    JOIN pg_class c     ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p')
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg\\_%'
`;

/**
 * Scan an Atlas plan (the SQL printed by `schema apply --dry-run`) and return
 * the statements that would destroy data. An empty array means the plan is
 * safe to auto-approve.
 *
 * `columnTypes` is what the database holds now. A type change to a column it
 * does not list is flagged: not knowing what a column is means not knowing
 * whether the change keeps its values.
 *
 * `constraints` are the CHECK, EXCLUDE, UNIQUE and foreign key constraints the
 * database holds now.
 * A `DROP CONSTRAINT` of one of them is flagged; of any other constraint (a
 * foreign key, a `UNIQUE`) it is not, as before.
 */
export function detectDestructiveStatements(
    planSql: string,
    columnTypes: readonly ExistingColumnType[] = [],
    constraints: readonly ExistingConstraint[] = []
): DestructiveStatement[] {
    const found: DestructiveStatement[] = [];
    const { statements, announced } = readPlan(planSql);
    // Fail closed on a plan this could not read. Atlas says how many statements
    // it planned; reading a different number means its rendering changed under
    // us, and a gate that has not read the plan cannot call it safe, nor can
    // anybody approve what it did not show: `db push` stops there.
    if (announced !== undefined && announced !== statements.length) {
        found.push({
            statement: `Planning migration statements (${announced} in total)`,
            kind: "UNREADABLE PLAN",
            detail: `Atlas announced ${announced} statement(s) and ${statements.length} could be read`
        });
    }
    for (const statement of statements) {
        if (OWN_BLOCK_RE.test(statement)) continue;
        // One finding per statement, under the label that says the most, with
        // everything else it does in the detail: Atlas folds a key change, a
        // retype and a drop into one `ALTER TABLE`, and a reader shown only
        // the first would approve the rest unread.
        const words = wordsOf(statement);
        const dropped = DESTRUCTIVE_PATTERNS.find(({ re }) => re.test(words));
        const rekeyed = describePrimaryKeyChange(statement);
        const lossy = parseColumnTypeChanges(statement)
            .map(change => ({ change, from: currentTypeOf(change, columnTypes) }))
            .filter(({ change, from }) => from === undefined || !isLosslessTypeChange(from, change.to))
            .map(({ change, from }) => `"${change.column}" ${from ?? "(current type unknown)"} → ${change.to}`)
            .join("; ");
        const unenforced = describeConstraintDrops(statement, constraints);
        const kind = dropped?.label
            ?? (rekeyed ? "PRIMARY KEY CHANGE" : lossy ? "ALTER COLUMN TYPE" : unenforced ? "DROP CONSTRAINT" : undefined);
        if (!kind) continue;
        const detail = [rekeyed, lossy, unenforced].filter(Boolean).join("; ");
        found.push(detail ? { statement, kind, detail } : { statement, kind });
    }
    return found;
}

/** A column an `ALTER TABLE` retypes, with the type the plan gives it. */
interface ColumnTypeChange {
    /** Absent when the plan did not qualify the table. */
    schema?: string;
    table: string;
    column: string;
    /** As the plan writes it, without any `USING` or `COLLATE`. */
    to: string;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const ALTER_TABLE_RE = new RegExp(
    String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${IDENT})(?:\.(${IDENT}))?\s+([\s\S]*)$`, "i"
);
const TYPE_CLAUSE_RE = new RegExp(
    String.raw`^ALTER\s+(?:COLUMN\s+)?(${IDENT})\s+(?:SET\s+DATA\s+)?TYPE\s+([\s\S]+)$`, "i"
);

const unquote = (ident: string): string =>
    ident.startsWith("\"") ? ident.slice(1, -1).replace(/""/g, "\"") : ident;

/**
 * Split an `ALTER TABLE`'s clause list on its top-level commas — the ones
 * outside parentheses and quotes, so `TYPE numeric(10, 2)` stays one clause.
 */
export function splitClauses(body: string): string[] {
    const clauses: string[] = [];
    let depth = 0;
    let start = 0;
    for (const span of readSql(body).spans) {
        if (span.kind !== "code") continue;
        for (let i = span.start; i < span.end; i++) {
            const ch = body[i];
            if (ch === "(") {
                depth++;
            } else if (ch === ")") {
                depth--;
            } else if (ch === "," && depth === 0) {
                clauses.push(body.slice(start, i).trim());
                start = i + 1;
            }
        }
    }
    clauses.push(body.slice(start).trim());
    return clauses.filter(clause => clause.length > 0);
}

/**
 * The statement from its `ALTER TABLE` on, wherever on a line that starts.
 *
 * {@link readPlan} hands over clean statements. This is the second line of
 * defence for text it could not clean — a rendering it does not know yet —
 * where a line of prose above the statement must not hide the statement, which
 * is exactly how an anchored match once read Atlas's whole plan as safe.
 */
export function fromAlterTable(statement: string): string {
    const start = /(?:^|\n)[ \t]*(?:->[ \t]*)?(ALTER\s+TABLE\b)/i.exec(statement);
    return start ? statement.slice(start.index + start[0].length - start[1].length).trim() : statement.trim();
}

/**
 * Every `ALTER COLUMN … [SET DATA] TYPE` in one statement. Atlas prints its
 * dry-run statements under a `-> ` marker and puts several clauses in one
 * `ALTER TABLE`, so both are handled.
 */
function parseColumnTypeChanges(statement: string): ColumnTypeChange[] {
    const table = ALTER_TABLE_RE.exec(fromAlterTable(statement));
    if (!table) return [];
    const [schema, name] = table[2]
        ? [unquote(table[1]), unquote(table[2])]
        : [undefined, unquote(table[1])];
    const changes: ColumnTypeChange[] = [];
    for (const clause of splitClauses(table[3])) {
        const match = TYPE_CLAUSE_RE.exec(clause);
        if (!match) continue;
        const to = match[2].split(/\s+(?:USING|COLLATE)\s/i)[0].trim();
        changes.push({ schema, table: name, column: unquote(match[1]), to });
    }
    return changes;
}

/** `ADD [CONSTRAINT "x"] PRIMARY KEY ("a", "b")`, one clause of an `ALTER TABLE`. */
const ADD_PRIMARY_KEY_RE = new RegExp(
    String.raw`^ADD\s+(?:CONSTRAINT\s+${IDENT}\s+)?PRIMARY\s+KEY\b\s*(?:\(([^)]*)\))?`, "i"
);
/** `DROP CONSTRAINT [IF EXISTS] "x"`, one clause of an `ALTER TABLE`. */
const DROP_CONSTRAINT_RE = new RegExp(
    String.raw`^DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?(${IDENT})`, "i"
);

/** What a row loses when the columns that address it change. */
const ROW_ADDRESS_LOST = "every row's id changes, so anything that refers to a row by its id — a URL, " +
    "a foreign key, an id stored elsewhere — stops finding it";

/**
 * What an `ALTER TABLE` does to the table's primary key, in a sentence — or
 * `undefined` when it leaves the key alone.
 *
 * The key is a row's address: Corabase reads, links and routes every row by it.
 * Atlas plans a key change as `DROP CONSTRAINT "<table>_pkey", ADD PRIMARY KEY
 * (…)` — one routine-looking statement that names no DROP of data — so moving
 * a collection from `(id)` to `(id, locale)` re-keyed a populated table with
 * no prompt. A `CREATE TABLE`'s own `PRIMARY KEY` is not a change and is never
 * read here: only an `ALTER TABLE`'s clauses are. A dropped constraint counts
 * as the key when it carries Postgres's default name for one, `<table>_pkey`;
 * a key under another name is caught by the `ADD PRIMARY KEY` that replaces it.
 */
function describePrimaryKeyChange(statement: string): string | undefined {
    const alter = ALTER_TABLE_RE.exec(fromAlterTable(statement));
    if (!alter) return undefined;
    const table = alter[2] ? `${alter[1]}.${alter[2]}` : alter[1];

    let added: string | undefined;
    let dropped: string | undefined;
    for (const clause of splitClauses(alter[3])) {
        const add = ADD_PRIMARY_KEY_RE.exec(clause);
        if (add) {
            added = add[1] === undefined ? "a new key" : `(${add[1].split(",").map(c => c.trim()).join(", ")})`;
            continue;
        }
        const drop = DROP_CONSTRAINT_RE.exec(clause);
        if (drop && unquote(drop[1]).endsWith("_pkey")) dropped = drop[1];
    }

    if (added && dropped) return `${table} is re-keyed on ${added}: ${ROW_ADDRESS_LOST}`;
    if (added) {
        return `${table} gets the primary key ${added}: rows are addressed by it from now on, ` +
            "and the push fails if two rows share a value";
    }
    if (dropped) return `${table} loses its primary key ${dropped}: ${ROW_ADDRESS_LOST}`;
    return undefined;
}

/**
 * The CHECK and EXCLUDE constraints an `ALTER TABLE` drops, in a sentence — or
 * `undefined` when it drops none.
 *
 * Matched by name on the statement's table, in its schema when the plan names
 * one (Atlas always does). A constraint the catalogue read does not list, such
 * as the primary key, is not this.
 */
function describeConstraintDrops(statement: string, constraints: readonly ExistingConstraint[]): string | undefined {
    if (constraints.length === 0) return undefined;
    const alter = ALTER_TABLE_RE.exec(fromAlterTable(statement));
    if (!alter) return undefined;
    const [schema, table] = alter[2] ? [unquote(alter[1]), unquote(alter[2])] : [undefined, unquote(alter[1])];

    const lost: string[] = [];
    const clauses = splitClauses(alter[3]);
    // A foreign key dropped and added back under its name in the same
    // statement is a changed key (its `ON DELETE`, its target), not a lost one.
    // A UNIQUE is replaced under the name `.unique()` gives it.
    const readded = new Set(clauses.flatMap(clause => {
        const added = /^ADD\s+CONSTRAINT\s+("(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)/i.exec(clause.trim());
        return added ? [unquote(added[1])] : [];
    }));
    const unique = new Set(clauses.flatMap(clause => {
        const added = /^ADD\s+(?:CONSTRAINT\s+(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)\s+)?UNIQUE\s*\(\s*("(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)\s*\)/i.exec(clause.trim());
        return added ? [unquote(added[1])] : [];
    }));
    for (const clause of clauses) {
        const drop = DROP_CONSTRAINT_RE.exec(clause);
        if (!drop) continue;
        const name = unquote(drop[1]);
        const constraint = constraints.find(c => c.table === table && c.name === name
            && (schema === undefined || c.schema === schema)
            && !(c.kind === "foreign key" && readded.has(name))
            && !(c.kind === "unique" && c.column && unique.has(c.column)));
        if (constraint) lost.push(`${constraint.kind.toUpperCase()} "${name}"`);
    }
    if (lost.length === 0) return undefined;
    const subject = schema ? `${schema}.${table}` : table;
    return `${subject} loses ${lost.join(", ")}: no row is lost, and the database accepts every row ` +
        `${lost.length === 1 ? "it refuses" : "they refuse"} today` +
        (lost.some(item => item.startsWith("FOREIGN KEY"))
            ? ". A one-column foreign key is a relation's: it goes when its relation is removed from the table; keep the relation to keep the key"
            : "");
}

/**
 * The column's current type. A table named without its schema matches in any
 * schema, but only when every match agrees — two same-named tables with
 * different types leave the answer unknown.
 */
function currentTypeOf(change: ColumnTypeChange, columnTypes: readonly ExistingColumnType[]): string | undefined {
    const types = new Set(columnTypes
        .filter(col => col.table === change.table && col.column === change.column
            && (change.schema === undefined || col.schema === change.schema))
        .map(col => col.type));
    return types.size === 1 ? [...types][0] : undefined;
}

/** Spellings of one type, mapped to one name. Anything absent compares verbatim. */
const TYPE_ALIASES: Record<string, string> = {
    "int": "integer",
    "int4": "integer",
    "int2": "smallint",
    "int8": "bigint",
    "character varying": "varchar",
    "decimal": "numeric",
    "timestamp without time zone": "timestamp",
    "timestamp with time zone": "timestamptz",
    "time without time zone": "time",
    "time with time zone": "timetz",
    "bool": "boolean",
    "float4": "real",
    "float8": "double precision",
    "character": "bpchar",
    "char": "bpchar"
};

/** Decimal digits each integer type holds, which is what a `numeric` must hold too. */
const INTEGER_DIGITS: Record<string, number> = { smallint: 5, integer: 10, bigint: 19 };

/** Types whose modifier is a fractional-seconds precision, 6 when absent. */
const SECONDS_PRECISION = new Set(["timestamp", "timestamptz", "time", "timetz"]);

interface ParsedType {
    base: string;
    /** The modifier, e.g. `[10, 2]` for `numeric(10,2)`. */
    args?: number[];
    /** Array dimensions. */
    dims: number;
}

function parseType(raw: string): ParsedType {
    let text = raw.trim().replace(/\s+/g, " ");
    let dims = 0;
    for (let suffix = /\s*\[\d*\]$/.exec(text); suffix; suffix = /\s*\[\d*\]$/.exec(text)) {
        dims++;
        text = text.slice(0, suffix.index);
    }
    // A quoted name is a user-defined type, compared exactly as written.
    if (text.includes("\"")) return { base: text, dims };
    text = text.toLowerCase().replace(/^pg_catalog\./, "");
    let args: number[] | undefined;
    const modifier = /\(([^)]*)\)/.exec(text);
    if (modifier) {
        args = modifier[1].split(",").map(part => Number(part.trim()));
        text = `${text.slice(0, modifier.index)} ${text.slice(modifier.index + modifier[0].length)}`
            .replace(/\s+/g, " ")
            .trim();
    }
    return { base: TYPE_ALIASES[text] ?? text, args, dims };
}

/** Does moving from one modifier to another, on the same type, keep every value? */
function modifierWidens(base: string, from: number[] | undefined, to: number[] | undefined): boolean {
    if (JSON.stringify(from) === JSON.stringify(to)) return true;
    if (base === "varchar") {
        return to === undefined || (from !== undefined && to[0] >= from[0]);
    }
    if (base === "numeric") {
        if (to === undefined) return true;
        if (from === undefined) return false;
        const [p1, s1 = 0] = from;
        const [p2, s2 = 0] = to;
        return s2 >= s1 && p2 - s2 >= p1 - s1;
    }
    if (SECONDS_PRECISION.has(base)) {
        return (to?.[0] ?? 6) >= (from?.[0] ?? 6);
    }
    return false;
}

/**
 * Is `ALTER COLUMN … TYPE to` a widening, one that keeps every value exactly
 * as it was?
 *
 * Deliberately short. Everything not listed needs a confirmation, including
 * changes that are usually harmless: `timestamp` → `timestamptz` reads each
 * value in the session's time zone, `json` → `jsonb` drops duplicate keys,
 * `real` → `double precision` prints 0.1 as 0.100000001490116, and `integer` →
 * `text` keeps the digits but changes what the column is.
 *
 *  - the same type, with a modifier at least as wide (`varchar(100)` →
 *    `varchar(255)`, `numeric(10,2)` → `numeric(12,2)` or unbounded,
 *    `timestamptz(3)` → `timestamptz`);
 *  - `smallint` → `integer` → `bigint`, and any of them to a `numeric` with
 *    room for all their digits;
 *  - `varchar(n)` → `text`, and `text` → an unbounded `varchar`;
 *  - `uuid` → `text` (or a `varchar` of 36 or more), its one exact spelling.
 *
 * Arrays follow their element type, and never gain or lose a dimension.
 */
export function isLosslessTypeChange(from: string, to: string): boolean {
    const a = parseType(from);
    const b = parseType(to);
    if (a.dims !== b.dims) return false;
    if (a.args?.some(Number.isNaN) || b.args?.some(Number.isNaN)) return false;
    if (a.base === b.base) return modifierWidens(a.base, a.args, b.args);

    const fromDigits = INTEGER_DIGITS[a.base];
    if (fromDigits !== undefined) {
        const toDigits = INTEGER_DIGITS[b.base];
        if (toDigits !== undefined) return toDigits >= fromDigits;
        if (b.base === "numeric") {
            return b.args === undefined || b.args[0] - (b.args[1] ?? 0) >= fromDigits;
        }
        return false;
    }
    if (a.base === "varchar" && b.base === "text") return true;
    if (a.base === "text" && b.base === "varchar") return b.args === undefined;
    // A uuid has one exact text form, 36 characters: Supabase's user-id
    // columns move to text this way, because Corabase's user ids are text.
    if (a.base === "uuid") return b.base === "text" || (b.base === "varchar" && (b.args === undefined || b.args[0] >= 36));
    return false;
}

/**
 * What a set of findings does, for the line above them: how many destroy data
 * and how many only drop a constraint the database enforces. A dropped CHECK
 * or foreign key loses no row, and a header saying "DESTROY data" above a line
 * saying "no row is lost" read as a contradiction.
 */
export function describeDestructiveFindings(found: readonly DestructiveStatement[]): string {
    const constraintsOnly = found.filter(item => item.kind === "DROP CONSTRAINT").length;
    const destroying = found.length - constraintsOnly;
    const parts = [
        destroying > 0 ? `${destroying} destroy${destroying === 1 ? "s" : ""} data` : undefined,
        constraintsOnly > 0 ? `${constraintsOnly} remove${constraintsOnly === 1 ? "s" : ""} a constraint the database enforces` : undefined
    ].filter(Boolean);
    return parts.join(", and ");
}

/**
 * What to do first when a dropped column was in fact renamed. A renamed column
 * is planned as one dropped and one added, so its values go with the old name.
 *
 * A plan that adds the new column too is one the database does not have yet:
 * renaming the old one there keeps the values and leaves nothing to drop. One
 * that only drops follows a boot that added the new column beside it, and the
 * values are copied over. In a migration the file is where the rename goes.
 *
 * A name left open is written without quotes: `"<new column>"` is one Postgres
 * takes, and pasted as it stood it renamed the column to that.
 */
export function renamedColumnHint(found: readonly DestructiveStatement[], where: "database" | "migration" = "database"): string[] {
    const renames: string[] = [];
    const updates = found.filter(item => item.kind === "DROP COLUMN").flatMap(item => {
        const table = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:"(?:[^"]|"")+"|\w+)(?:\.(?:"(?:[^"]|"")+"|\w+))?)/i.exec(item.statement)?.[1];
        if (!table) return [];
        const columns = (verb: string) => Array.from(
            withoutSpans(item.statement, ["string"]).matchAll(new RegExp(`\\b${verb}\\s+COLUMN\\s+(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+)?("(?:[^"]|"")+"|\\w+)`, "gi")),
            match => match[1]
        );
        // One dropped and added under its own name is made anew, as a column
        // that becomes a generated one is: no rename keeps its values.
        const remade = columns("DROP").filter(column => columns("ADD").includes(column));
        const dropped = columns("DROP").filter(column => !remade.includes(column));
        const added = columns("ADD").filter(column => !remade.includes(column));
        if (added.length === 0) return dropped.map(column => `         UPDATE ${table} SET <new column> = ${column};`);
        const single = dropped.length === 1 && added.length === 1;
        const to = single ? `${added[0]};` : `<new column>; -- one of ${added.join(", ")}`;
        renames.push(...dropped.map(column => `         ALTER TABLE ${table} RENAME COLUMN ${column} TO ${to}`));
        if (single) renames.push(...renamedEnum(found, item.statement, dropped[0], added[0]));
        return [];
    });
    const intro = "       A renamed column is planned as a drop, and its values go with it. If you renamed one,";
    const withType = renames.some(line => line.includes(" ALTER TYPE "));
    return [
        ...(renames.length > 0 ? ["", intro, where === "migration"
            ? `       put the rename in the migration file, in place of that drop and add${withType ? ", and of the type's CREATE and DROP" : ""}:`
            : "       rename it in the database first, then push again:", ...renames] : []),
        ...(updates.length > 0 ? ["", intro, "       copy them into the new column first (`cora dev` has already added it), then push again:", ...updates] : [])
    ];
}

/**
 * The rename of an enum column's type, which is named after the column. Left at
 * its old name the next push retypes the column, and a migration drops the type
 * while the renamed column still is of it.
 */
function renamedEnum(found: readonly DestructiveStatement[], statement: string, dropped: string, added: string): string[] {
    const bare = (name: string): string => name.replace(/^"|"$/g, "").replace(/""/g, "\"");
    const quoted = '"(?:[^"]|"")+"';
    const type = new RegExp(`\\bADD\\s+COLUMN\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${quoted}\\s+(?:${quoted}\\.)?(${quoted})`, "i").exec(statement)?.[1];
    if (!type || !bare(type).endsWith(`_${bare(added)}`)) return [];
    const before = `${bare(type).slice(0, -bare(added).length)}${bare(dropped)}`;
    return found.filter(item => item.kind === "DROP TYPE").flatMap(item => {
        const old = new RegExp(`\\bDROP\\s+TYPE\\s+(?:IF\\s+EXISTS\\s+)?((?:${quoted}\\.)?(${quoted}))`, "i").exec(item.statement);
        return old && bare(old[2]) === before ? [`         ALTER TYPE ${old[1]} RENAME TO ${type};`] : [];
    });
}

export type PushDecision = "apply" | "confirm" | "refuse";

/**
 * What a refused push says to whoever passed `--yes`. Until 0.44 it was an
 * alias of `--allow-destructive`; it means "take the defaults" everywhere
 * else, and agents pass it by reflex, so one habitual flag dropped a column.
 */
export const YES_DOES_NOT_APPROVE_DESTRUCTIVE =
    "--yes does not approve a change that destroys data (until 0.44 it did). Read the plan, then pass --allow-destructive.";

/**
 * Decide how `db push` should proceed given the plan's destructiveness and
 * the invocation context.
 *
 *  - A plan that could not be read in full → `refuse`, whatever was approved:
 *    what was not read may drop a table no declared one resembles.
 *  - No destructive statements → `apply` (safe to auto-approve).
 *  - Destructive + `--allow-destructive` → `apply` (operator opted in).
 *  - Destructive + interactive TTY → `confirm` (prompt before applying).
 *  - Destructive + non-interactive → `refuse` (never silently drop data in
 *    CI / scripts / agents).
 */
export function decidePushSafety(opts: {
    destructiveCount: number;
    allowDestructive: boolean;
    interactive: boolean;
    unreadable?: boolean;
}): PushDecision {
    if (opts.unreadable) return "refuse";
    if (opts.destructiveCount === 0) return "apply";
    if (opts.allowDestructive) return "apply";
    return opts.interactive ? "confirm" : "refuse";
}
