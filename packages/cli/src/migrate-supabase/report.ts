/**
 * What `cora migrate supabase` says when it is done: a summary on the
 * terminal, and `SUPABASE-MIGRATION.md` in the project with every item.
 */
import chalk from "chalk";

import type { MigrationItem, MigrationOutcome } from "@corabase/server-postgres";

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
    /** Paths written, relative to the project. */
    files: string[];
    /** The accounts table. */
    accountsTable: string;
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

/** The steps left, in the order they have to happen. */
export function nextSteps(report: MigrationReport): string[] {
    const has = (kind: MigrationItem["kind"]): boolean => report.items.some(item => item.kind === kind);
    return [
        "Read \"Needs a person\", and open the tables that should not stay closed.",
        "Install the dependencies (`pnpm install`). With no `DATABASE_URL` in `.env` the project uses a local database of its own. Set it to a new, empty database when you move there, never to the Supabase one: a push changes the database it is given.",
        "Run `cora db push`. It creates the tables, runs `backend/sql`, then creates the policies. On this first run use `push`, not `db generate` and `db migrate`: a migration does not run `backend/sql`, and policies here can call functions from it.",
        `Import the accounts, then the rows. \`cora users import users.csv --password-hashes bcrypt\` keeps the ids and the passwords in \`cora.${report.accountsTable}\`.`,
        ...(has("bucket") ? ["Copy the files of each bucket, keeping their keys."] : []),
        "Sign in as an ordinary user and try what they should not be able to do."
    ];
}

/** Text in a Markdown list item: no line of it can start a new block. */
const inline = (text: string): string => text.replace(/\s*\n\s*/g, " ").replace(/</g, "&lt;");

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
        `Requests reach tables in: ${report.exposedSchemas.length > 0 ? report.exposedSchemas.map(schema => `\`${schema}\``).join(", ") : "none (the source's API was off)"}. Tables in other schemas are closed.`,
        "",
        "## Next steps",
        "",
        ...nextSteps(report).map((step, i) => `${i + 1}. ${step}`)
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
    console.log("");
    if (planned) {
        console.log(`  Dry run: nothing was written. ${report.files.length} files would be. Run without --dry-run to write them.`);
        console.log("");
        return;
    }
    console.log(`  ${report.files.length} files written. Every item, with its SQL, is in ${chalk.cyan(`${projectArg}/${REPORT_FILE}`)}.`);
    console.log("");
    console.log(chalk.bold("  Next steps"));
    nextSteps(report).forEach((step, i) => console.log(`    ${i + 1}. ${step}`));
    console.log("");
}
