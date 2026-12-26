/**
 * Which of the three ways onto the database a project is on, read before
 * `cora db migrate` and `cora db push` act on it.
 *
 * Boot ensures the additive part of the schema on every start, `db push` syncs
 * it directly, and `db generate` + `db migrate` carry it as files. A database
 * the first two set up holds the tables the first migration creates and records
 * no migration, so `db migrate` there stops on `already exists` part-way through
 * Atlas's run. That case is read here first: the tables the pending migrations
 * create, and whether any already exist on a database with no history. The
 * baseline is the user's decision, so the command stops and names it rather
 * than recording one itself.
 *
 * The reverse is `db push` on a database that records migrations: the push
 * changes it outside them, and the next migration that makes the same change
 * stops the same way. That one is a note, not a refusal.
 */
import { readSql, withoutSpans } from "../utils/sql-lexer";
import { detectDestructiveStatements, splitSqlStatements } from "./destructive-sql";

/** How many existing tables the refusal names before "and N more". */
const TABLES_NAMED = 3;

/** A table a migration creates, as Postgres resolves it. */
export interface CreatedTable {
    schema: string;
    table: string;
}

/** The part of a client this module queries through: `pg`'s and PGlite's both fit. */
export interface TableQueryable {
    query<R extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

/** One identifier as written in DDL: `"Posts"` keeps its case, `posts` folds to lower case. */
function identifier(raw: string): string {
    return raw.startsWith("\"") ? raw.slice(1, -1).replace(/""/g, "\"") : raw.toLowerCase();
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const CREATE_TABLE = new RegExp(
    String.raw`^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?(${IDENT})(?:\s*\.\s*(${IDENT}))?`,
    "gim"
);

/**
 * The tables a migration file creates with a plain `CREATE TABLE`, in order.
 *
 * `CREATE TABLE IF NOT EXISTS` is left out: it does not fail on a table that is
 * already there. An unqualified name is `public`'s, where Corabase puts tables.
 */
export function tablesCreatedBy(sql: string): CreatedTable[] {
    const tables: CreatedTable[] = [];
    for (const match of sql.matchAll(CREATE_TABLE)) {
        if (match[1]) continue;
        const first = identifier(match[2]);
        tables.push(match[3] ? { schema: first, table: identifier(match[3]) } : { schema: "public", table: first });
    }
    return tables;
}

/** `schema.table`, or `table` alone in `public`, as the messages name it. */
export function displayTableName({ schema, table }: CreatedTable): string {
    return schema === "public" ? table : `${schema}.${table}`;
}

function quoted(name: string): string {
    return `"${name.replace(/"/g, "\"\"")}"`;
}

/** Which of `tables` already exist on the database, in the order given. */
export async function existingTables(client: TableQueryable, tables: readonly CreatedTable[]): Promise<CreatedTable[]> {
    if (tables.length === 0) return [];
    const names = tables.map(t => `${quoted(t.schema)}.${quoted(t.table)}`);
    const result = await client.query<{ name: string }>(
        "SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL",
        [names]
    );
    const present = new Set(result.rows.map(row => row.name));
    return tables.filter((_, i) => present.has(names[i]));
}

/**
 * What a boot never runs besides the destructive: a rename, `COLUMN` said or
 * not, and a statement on rows. A constraint's rename changes nothing a boot
 * or a query reads.
 */
const NOT_DONE_BY_BOOT = /\bRENAME\b(?!\s+CONSTRAINT\b)|(?:^|;)\s*(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\b/i;

/** A statement on rows anywhere in a text: `FOR UPDATE`, `ON UPDATE CASCADE` and `GRANT UPDATE ON` are none. */
const WRITES_ROWS = /(?<!\b(?:FOR(?:\s+NO\s+KEY)?|ON|BEFORE|AFTER|OR|OF)\s+)\bUPDATE\s+(?!(?:ON|OF|TO)\b)["'\w%]|\b(?:INSERT|MERGE)\s+INTO\b|\bDELETE\s+FROM\b/i;

/** The blocks Corabase writes into a migration itself, whose rows boot writes too: a rollup's, and its own notes. */
const OWN_BLOCK = /^DO\s+\$(?:cora|corabase|rebase)(?:_\w+)?\$/;

/**
 * Whether a statement writes rows from inside: a `WITH … UPDATE`, or a `DO`
 * block. A block may also run a string, so its strings are read as well.
 */
function writesRowsInside(statement: string): boolean {
    if (/^WITH\b/i.test(statement)) return WRITES_ROWS.test(withoutSpans(statement, ["string", "dollar-quoted", "quoted-identifier"]));
    if (!/^DO\b/i.test(statement) || OWN_BLOCK.test(statement)) return false;
    return readSql(statement).spans
        .filter(({ kind }) => kind === "dollar-quoted" || kind === "string")
        .map(({ start, end }) => withoutSpans(statement.slice(start, end).replace(/^\$[^$]*\$|^'|\$[^$]*\$$|'$/g, ""), ["line-comment", "block-comment"]))
        .some(body => WRITES_ROWS.test(body) || /\bRENAME\b(?!\s+CONSTRAINT\b)/i.test(body));
}

/**
 * The first migration after the initial one that does what a boot never does —
 * drop, rename, change a column's type, write rows — and the version before
 * it, or `null` when there is no such migration. A boot that set the database up got as
 * far as that version, so it is the one to record: recording the newest marks
 * a drop or a rename as done that never ran, and nothing says so.
 */
export function bootStoppedBefore(migrations: readonly { version: string; sql: string }[]): { version: string; next: string } | null {
    const index = migrations.findIndex(({ sql }, i) => i > 0 && (
        detectDestructiveStatements(sql).length > 0 ||
        NOT_DONE_BY_BOOT.test(withoutSpans(sql, ["string", "dollar-quoted", "quoted-identifier", "line-comment", "block-comment"])) ||
        splitSqlStatements(sql).some(writesRowsInside)));
    return index > 0 ? { version: migrations[index - 1].version, next: migrations[index].version } : null;
}

/**
 * Why `cora db migrate` without `--baseline` cannot run here, or `null`.
 *
 * Only on a database that records no migration: with history, Atlas runs from
 * the next version and any clash is a single migration's, which the failure
 * banner names.
 *
 * @param state.latestRecorded the newest version the database records, or null.
 * @param state.existing the tables the pending migrations create that already exist.
 * @param state.newestVersion the newest migration file's version: what boot set up.
 * @returns the refusal, its first line the error and the rest the detail.
 */
export function provisionedWithoutHistoryProblem(state: {
    latestRecorded: string | null;
    existing: readonly CreatedTable[];
    newestVersion: string | null;
    /** See {@link bootStoppedBefore}. */
    bootStopped?: { version: string; next: string } | null;
    /** What the printed command needs to reach the same database: `""`, or ` --database analytics`. */
    commandSuffix?: string;
}): string | null {
    if (state.latestRecorded !== null || state.existing.length === 0 || state.newestVersion === null) return null;
    const names = state.existing.slice(0, TABLES_NAMED).map(t => `"${displayTableName(t)}"`);
    const more = state.existing.length - names.length;
    const listed = more > 0
        ? `${names.join(", ")} and ${more} more`
        : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    const version = state.bootStopped?.version ?? state.newestVersion;
    return [
        "This database already has the tables your migrations create, and records no migration as applied. Nothing was run.",
        `A Corabase boot or \`cora db push\` set it up without migrations: ${listed} ${state.existing.length === 1 ? "is" : "are"} there, so the first migration would stop on "already exists".`,
        "Record once that it already holds the migrations, and migrate from the next one:",
        "",
        `  cora db migrate${state.commandSuffix ?? ""} --baseline ${version}`,
        "",
        `That marks ${version} and every migration before it as applied; every later \`cora db migrate\` is an ordinary one.`,
        state.bootStopped
            ? `${state.bootStopped.next} drops, renames, changes a type or writes rows, which boot never does, so migrating runs it next. If this database already has that change, from \`cora db push\` or because it was first set up after it, baseline at ${state.newestVersion} instead.`
            : "Boot never drops, renames or writes rows: if one of those migrations does, baseline at the version before it instead."
    ].join("\n");
}

/**
 * The one line `cora db push` prints on a database that records migrations,
 * or `null` on one that records none.
 */
export function pushOnMigratedDatabaseNote(latestRecorded: string | null): string | null {
    if (latestRecorded === null) return null;
    return `This database is on migrations (newest recorded: ${latestRecorded}): \`cora db push\` changes it outside them, ` +
        "so the next migration that makes the same change stops on \"already exists\" — apply changes here with " +
        "`cora db generate` and `cora db migrate` instead.";
}
