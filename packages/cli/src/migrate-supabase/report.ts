/**
 * What `cora migrate supabase` says when it is done: a summary on the
 * terminal, and `SUPABASE-MIGRATION.md` in the project with every item.
 */
import chalk from "chalk";

import type { MigrationItem, MigrationOutcome } from "@corabase/server-postgres/supabase";

/** The report's file, in the project root. */
export const REPORT_FILE = "SUPABASE-MIGRATION.md";

/** What the report is about. */
export interface MigrationReport {
    /** `converted` once written, `planned` for a dry run. */
    status: "converted" | "planned";
    source: { kind: "database" | "migrations"; label: string };
    /** The project's folder. */
    project: string;
    /** Schemas whose tables requests may reach. */
    exposedSchemas: string[];
    /** The source did not say which schemas its API served, so Supabase's default is taken. */
    exposedSchemasAssumed: boolean;
    /** Paths written, relative to the project. */
    files: string[];
    /** The accounts table. */
    accountsTable: string;
    /** Files `--force` replaced, and where the project's own version went. */
    replaced: { file: string; kept: string }[];
    /** What of the source a copy of the rows takes. */
    rows: { schemas: string[]; exclude: string[] };
    items: MigrationItem[];
}

const TITLES: readonly (readonly [MigrationOutcome, string, string])[] = [
    ["needs-a-person", "Needs a person", "Each of these is closed, switched off or left out until somebody decides."],
    ["not-carried", "Could not be carried", "Nothing in the project stands for these."],
    ["converted", "Converted", "Read these over: they are what the app now relies on."]
];

const of = (items: readonly MigrationItem[], outcome: MigrationOutcome): MigrationItem[] => items.filter(item => item.outcome === outcome);

/** `3 tables, 1 policy`. */
export function countKinds(items: readonly MigrationItem[]): string {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    const plural = (kind: string): string => ["accounts", "realtime", "access"].includes(kind) ? kind
        : kind.endsWith("y") ? `${kind.slice(0, -1)}ies` : kind.endsWith("x") ? `${kind}es` : `${kind}s`;
    return [...counts].map(([kind, count]) => `${count} ${count === 1 ? kind : plural(kind)}`).join(", ");
}

/** A step, and the commands it is done with. */
export interface Step {
    text: string;
    commands?: string[];
}

/** The accounts an import takes: it cannot say that one is banned or deleted, and refuses one with no email. */
const IMPORTED = "deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> ''";

const EXPORT_ACCOUNTS = "psql \"$SUPABASE_DB_URL\" -c \"\\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users " +
    `where ${IMPORTED}) to users.csv csv header"`;

/**
 * The other accounts, switched off. `anonymous.local` is the domain the server
 * never sends mail to. Written as INSERTs, like the rows: the managed
 * development database does not take `COPY … FROM stdin`, and hangs on it.
 */
const leftOutAccounts = (table: string): string[] => [
    `psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.${table} (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', ` +
        `id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (${IMPORTED})" > left-out.sql`,
    "psql \"$TARGET_URL\" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql"
];

/** A name for `pg_dump --schema` or `--table`: quoted when it is not plain, for pg_dump and then for the shell. */
const pattern = (name: string): string => {
    const quoted = name.split(".").map(part => /^[a-z_][a-z0-9_]*$/.test(part) ? part : `"${part.replace(/"/g, "\"\"")}"`).join(".");
    return quoted === name ? name : `'${quoted.replace(/'/g, "'\\''")}'`;
};

/** The steps left, in the order they have to happen. */
export function nextSteps(report: MigrationReport): Step[] {
    const has = (kind: MigrationItem["kind"]): boolean => report.items.some(item => item.kind === kind);
    const triggers = report.files.includes("scripts/before-rows.sql");
    const leftOut = report.items.some(item => item.kind === "accounts" && item.name === "accounts left out");
    const { schemas, exclude } = report.rows;
    return [
        ...(report.replaced.length > 0 ? [{ text: `Bring your own changes back from ${report.replaced.map(({ kept }) => `\`${kept}\``).join(", ")}, then delete ${report.replaced.length === 1 ? "it" : "them"}.` }] : []),
        { text: "Read \"Needs a person\", and open the tables that should not stay closed." },
        { text: "Install the dependencies (`pnpm install`). With no `DATABASE_URL` in `.env` the project uses a local database of its own. Set it to a new, empty database when you move there, never to the Supabase one: a push changes the database it is given. " +
            "Below, `SUPABASE_DB_URL` is the old database's connection string and `TARGET_URL` the new one's, which `cora db url` prints." },
        { text: "Run `cora db push`. It creates the tables, runs `backend/sql`, then creates the policies. On this first run use `push`, not `db generate` and `db migrate`: a migration does not run `backend/sql`, and policies here can call functions from it." },
        {
            text: `Import the accounts before the rows, with the project running. They keep their ids and passwords in \`cora.${report.accountsTable}\`. ${leftOut ? "The last two commands bring in the banned, deleted and email-less ones, switched off. " : ""}\`users.csv\` holds password hashes: delete it afterwards.`,
            commands: [EXPORT_ACCOUNTS, "cora users import users.csv --password-hashes bcrypt", ...(leftOut ? leftOutAccounts(report.accountsTable) : [])]
        },
        ...(schemas.length > 0 ? [{
            text: `Copy the rows${triggers ? ", with the carried triggers off: they ran for these rows once already" : ""}. It is one transaction: if a row is refused, nothing is loaded${triggers ? " and the triggers are still on" : ""}. \`data.sql\` holds every row: delete it afterwards.`,
            commands: [
                `pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --no-owner${schemas.map(name => ` --schema=${pattern(name)}`).join("")}${exclude.map(name => ` --exclude-table=${pattern(name)}`).join("")} > data.sql`,
                // The dump empties search_path, and every connection to the managed
                // development database shares one session: the app would find no table.
                `psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction${triggers ? " -f scripts/before-rows.sql" : ""} -f data.sql${triggers ? " -f scripts/after-rows.sql" : ""} -c "reset all"`
            ]
        }] : []),
        ...(has("bucket") ? [{ text: "Copy the files of each bucket, keeping their keys. In a private bucket, first move any whose key starts with `public/`: here those are served to anyone." }] : []),
        { text: "Sign in as an ordinary user and try what they should not be able to do." }
    ];
}

/** Which schemas requests reach, and whether the source said so. */
function reachOf(report: MigrationReport): string {
    const names = report.exposedSchemas.length > 0 ? report.exposedSchemas.map(schema => `\`${schema}\``).join(", ") : "none (the source's API was off)";
    return `Requests reach tables in: ${names}. Tables in other schemas are closed.` +
        (report.exposedSchemasAssumed ? " This is assumed: the source does not say which schemas its API served, and Supabase's default is `public`. Check it under API settings in the Supabase dashboard; if `public` was not served there, its tables are more open here than they were." : "");
}

/** Text in a Markdown list item: no line of it can start a new block. Code between backticks is shown as typed, so it is left alone. */
const inline = (text: string): string => text.replace(/\s*\n\s*/g, " ").replace(/`[^`]*`|</g, found => found === "<" ? "&lt;" : found);

/** A fence longer than any run of backticks in the code. */
function fence(sql: string): string {
    const longest = Math.max(0, ...[...sql.matchAll(/`+/g)].map(match => match[0].length));
    return "`".repeat(Math.max(3, longest + 1));
}

/** The whole report as Markdown. */
export function renderReport(report: MigrationReport): string {
    const lines = [
        "# Migration from Supabase",
        "",
        `Read from ${report.source.kind === "database" ? "the database at" : "the migrations in"} \`${report.source.label}\` by \`cora migrate supabase\`. The source was only read.`,
        "",
        "A table is never more open here than it was there. A policy that could not be translated exactly closes its table: administrators and the server's own code reach it, nobody else.",
        "",
        reachOf(report),
        "",
        "## Next steps",
        "",
        ...nextSteps(report).flatMap(({ text, commands }, i) => [`${i + 1}. ${text}`, ...(commands ? ["", "   ```bash", ...commands.map(command => `   ${command}`), "   ```", ""] : [])])
    ];
    for (const [outcome, title, about] of TITLES) {
        const items = of(report.items, outcome);
        lines.push("", `## ${title} (${items.length})`, "", items.length > 0 ? about : "Nothing.");
        for (const kind of new Set(items.map(item => item.kind))) {
            lines.push("", `### ${kind.charAt(0).toUpperCase()}${kind.slice(1)}`, "");
            for (const item of items.filter(candidate => candidate.kind === kind)) {
                lines.push(`- **${inline(item.name)}**: ${inline(item.detail)}`);
                if (item.sql) {
                    const mark = fence(item.sql);
                    lines.push("", ...[`${mark}sql`, ...item.sql.trim().split("\n"), mark].map(line => `  ${line}`.trimEnd()), "");
                }
            }
        }
    }
    return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

/** The summary a person reads in the terminal. */
export function printReport(report: MigrationReport, projectArg: string): void {
    const planned = report.status === "planned";
    console.log("");
    console.log(chalk.bold(`cora migrate supabase: ${report.source.label} → ${projectArg}`));
    for (const [outcome, title] of TITLES) {
        const items = of(report.items, outcome);
        if (items.length === 0) continue;
        const color = outcome === "converted" ? chalk.green : outcome === "needs-a-person" ? chalk.yellow : chalk.red;
        console.log("");
        console.log(color.bold(`  ${title}: ${countKinds(items)}`));
        // What came across is the file's business; what did not is said here.
        if (outcome === "converted") continue;
        for (const item of items) {
            if (item.follows) continue;
            console.log(`    ${color("·")} ${item.kind} ${chalk.bold(item.name)}`);
            console.log(chalk.gray(`      ${item.detail}`));
        }
    }
    if (report.exposedSchemasAssumed) {
        console.log("");
        console.log(chalk.yellow(`  ${reachOf(report)}`));
    }
    console.log("");
    if (planned) {
        console.log(`  Dry run: nothing was written. ${report.files.length} files would be. Run without --dry-run to write them.`);
        console.log("");
        return;
    }
    console.log(`  ${report.files.length} files written. Every item, with its SQL, is in ${chalk.cyan(`${projectArg}/${REPORT_FILE}`)}.`);
    console.log("");
    console.log(chalk.bold("  Next steps"));
    nextSteps(report).forEach(({ text, commands }, i) => {
        console.log(`    ${i + 1}. ${text}`);
        for (const command of commands ?? []) console.log(chalk.cyan(`         ${command}`));
    });
    console.log("");
}
