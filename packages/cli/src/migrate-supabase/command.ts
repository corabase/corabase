/**
 * `cora migrate supabase <source> [dir]`: a Supabase project as a Corabase one.
 *
 * Reads everything and plans every file before it writes the first, so a
 * source that cannot be read leaves nothing behind. The source is only read.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import chalk from "chalk";

import { failAsJson, manifestFileIn } from "../utils/project";
import { scaffoldDirectoryConflicts, templatesPath } from "../commands/init";
import { redactConnectionPasswords } from "../utils/redact";
import { printReport, renderReport, REPORT_FILE, type MigrationReport } from "./report";
import { readSupabaseSource, SupabaseSourceError } from "./source";

/** The command's options, parsed. */
export interface MigrateSupabaseOptions {
    dryRun: boolean;
    json: boolean;
    force: boolean;
    /** `--expose-schema`: more schemas whose tables requests may reach. */
    exposeSchemas: readonly string[];
}

const DEFAULT_DIR = "corabase-app";

/** What this command exits with when it refuses. A run that leaves work for a person still succeeds, with 0. */
const ExitCode = { Failure: 1 } as const;

/** The help page. */
export function printMigrateSupabaseHelp(): void {
    console.log(`
${chalk.bold("cora migrate supabase")} — turn a Supabase project into a Corabase project

${chalk.bold("Usage")}
  cora migrate supabase <source> [dir] [options]

  ${chalk.gray("source")}   A Postgres connection string, or a supabase/ or supabase/migrations folder.
           Only read: a database gets one read-only transaction, and a folder is loaded
           into a Postgres inside this process.
  ${chalk.gray("dir")}      Where the project goes. Default: ./${DEFAULT_DIR}. A new directory is scaffolded first;
           an existing Corabase project gets the new files.

${chalk.bold("What it writes")}
  backend/schema/<table>.ts    every table, with its relations, checks, indexes and policies
  backend/schema/index.ts      every table, and the accounts table auth.users becomes
  backend/sql/*.sql            functions, triggers and what else a table does not state
  backend/sql/_drafts.sql      what has to be ported by hand. A push does not run it
  backend/resources.ts, backend/storage.ts   the buckets, and who may reach their files
  ${REPORT_FILE}        what was converted, what needs a person, what could not be carried

${chalk.bold("Access")}
  A table is never more open than it was. A policy that cannot be translated exactly is
  listed with its SQL, and its table is closed to everyone but administrators.

${chalk.bold("Options")}
  --dry-run               Print the report and write nothing. Start here.
  --json                  One JSON document on stdout, for a script or an agent
  --force                 Replace files the project already has. Each is kept beside
                          the new one as <file>.before-migration
  --expose-schema <name>  Let requests reach the tables of this schema too, under their policies.
                          Repeat it for several. Default: the schemas Supabase's API served

${chalk.bold("Examples")}
  cora migrate supabase ./supabase my-app --dry-run
  cora migrate supabase "$SUPABASE_DB_URL" my-app

The accounts, rows and files are not copied. The report has the steps for them.
Exits 0 when the project was written, with things left for a person or not: read the
report, or "items" in --json. Exits 1 when nothing was written.
`);
}

/** Print a refusal the way the caller reads it, and exit. */
function refuse(json: boolean, reason: string, code: string, hint?: string): never {
    // What was typed may be a connection string.
    const message = redactConnectionPasswords(reason);
    if (json) failAsJson(message, code, hint);
    console.error(chalk.red(`✗ ${message}`));
    if (hint) console.error(chalk.gray(`  ${hint}`));
    process.exit(ExitCode.Failure);
}

/** Run the command. */
export async function runMigrateSupabase(options: MigrateSupabaseOptions, sourceArg: string | undefined, dirArg: string | undefined): Promise<void> {
    const { json } = options;
    if (!sourceArg) {
        refuse(json, "Say what to migrate: a connection string, or a supabase/migrations folder.", "missing_source",
            "cora migrate supabase ./supabase my-app --dry-run");
    }
    const dir = dirArg ?? DEFAULT_DIR;
    const target = path.resolve(dir);
    const existing = fs.existsSync(target) && manifestFileIn(target) !== null;
    if (!existing) {
        if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
            refuse(json, `${dir} is a file.`, "directory_not_empty", "Name a new directory.");
        }
        const conflicts = fs.existsSync(target) ? scaffoldDirectoryConflicts(target) : [];
        if (conflicts.length > 0) {
            refuse(json, `${dir} is not empty and is not a Corabase project (${conflicts.slice(0, 5).join(", ")}).`, "directory_not_empty", "Name a new directory.");
        }
    }

    const source = await readSupabaseSource(sourceArg).catch((error: unknown) => {
        if (error instanceof SupabaseSourceError) refuse(json, error.message, "source_unreadable", error.hint);
        throw error;
    });
    const { mergeIndexModule, planSupabaseMigration } = await import("@corabase/server-postgres");
    const served = source.exposedSchemas ?? source.catalogue.exposedSchemas ?? ["public"];
    const known = new Set(source.catalogue.schemas.map(schema => schema.schema));
    const unknown = options.exposeSchemas.filter(schema => !known.has(schema));
    if (unknown.length > 0) {
        refuse(json, `The source has no schema ${unknown.map(name => `"${name}"`).join(", ")}.`, "unknown_schema", `It has ${[...known].join(", ")}.`);
    }
    const exposedSchemas = [...new Set([...served, ...options.exposeSchemas])].filter(schema => known.has(schema));
    const migration = planSupabaseMigration(source.catalogue, { exposedSchemas });
    for (const name of source.edgeFunctions) {
        migration.items.push({
            outcome: "needs-a-person", kind: "edge function", name,
            detail: "Edge functions run on Deno and are not converted. Port it to backend/functions, which run on Node."
        });
    }

    const files = new Map(migration.files);
    const indexFile = "backend/schema/index.ts";
    const report: MigrationReport = {
        status: options.dryRun ? "planned" : "converted",
        source: { kind: source.kind, label: source.label },
        project: target,
        exposedSchemas,
        files: [],
        exposedSchemasAssumed: source.exposedSchemas === undefined && source.catalogue.exposedSchemas === null,
        accountsTable: migration.accounts.table,
        replaced: [],
        rows: migration.rows,
        items: migration.items
    };
    files.set(REPORT_FILE, "");

    if (existing) {
        const currentIndex = path.join(target, indexFile);
        // Merged even with --force: a table the index stops exporting is one the next push drops.
        if (fs.existsSync(currentIndex)) {
            const exported = [...(files.get(indexFile) ?? "").matchAll(/^export \{ (\w+) \} from "([^"]+)";$/gm)].map(match => ({ identifier: match[1], importPath: match[2] }));
            files.set(indexFile, mergeIndexModule(fs.readFileSync(currentIndex, "utf8"), exported));
        }
        const taken = [...files].filter(([file]) => file !== indexFile && file !== REPORT_FILE)
            .filter(([file, content]) => fs.existsSync(path.join(target, file)) && !isUntouched(target, file) && fs.readFileSync(path.join(target, file), "utf8") !== content).map(([file]) => file);
        if (taken.length > 0 && !options.force) {
            refuse(json, `${dir} already has ${taken.length} of the files this writes, and nothing was written: ${taken.join(", ")}`, "files_exist",
                "Migrate into a new directory, or pass --force to replace them. It keeps each one beside the new file.");
        }
        report.replaced = taken.map(file => ({ file, kept: freeName(target, file) }));
    }
    report.files = [...files.keys()].sort();
    files.set(REPORT_FILE, renderReport(report));

    if (!options.dryRun) {
        if (!existing) {
            const failure = await scaffold(target);
            if (failure !== undefined) refuse(json, `Could not create the project in ${dir}: ${failure}`, "scaffold_failed");
        }
        for (const { file, kept } of report.replaced) fs.copyFileSync(path.join(target, file), path.join(target, kept));
        if (migration.accounts.table !== "users") renameScaffoldAccounts(target, migration.accounts);
        for (const [file, content] of files) {
            const at = path.join(target, file);
            fs.mkdirSync(path.dirname(at), { recursive: true });
            fs.writeFileSync(at, content);
        }
    }
    if (json) console.log(JSON.stringify(report, null, 2));
    else printReport(report, dir);
}

/** Files of the scaffold this command writes its own version of. */
const SCAFFOLD_FILES: ReadonlySet<string> = new Set(["backend/schema/users.ts", "backend/resources.ts", "backend/storage.ts"]);

/** Whether a file is still as `cora init` wrote it, so nothing of anybody's is in it. */
function isUntouched(target: string, file: string): boolean {
    if (!SCAFFOLD_FILES.has(file)) return false;
    const text = (at: string): string => fs.readFileSync(at, "utf8").replace(/\r\n/g, "\n").trim();
    const current = text(path.join(target, file));
    return [templatesPath("template", file), templatesPath("overlays", "baas", file)].some(at => fs.existsSync(at) && text(at) === current);
}

/** `<file>.before-migration`, or the first numbered one that is not taken by an earlier run. */
function freeName(target: string, file: string): string {
    const base = `${file}.before-migration`;
    let name = base;
    for (let i = 2; fs.existsSync(path.join(target, name)); i++) name = `${base}-${i}`;
    return name;
}

/**
 * `cora init` into the directory, as a child so that its own closing steps
 * are not printed before this command's. Resolves to what went wrong, if
 * anything did.
 */
function scaffold(target: string): Promise<string | undefined> {
    const args = [process.argv[1], "init", path.basename(target), "--template", "blank", "--yes", "--no-install"];
    fs.mkdirSync(path.dirname(target), { recursive: true });
    return new Promise(resolve => {
        const child = spawn(process.execPath, args, { cwd: path.dirname(target), stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
        child.on("error", error => resolve(error.message));
        child.on("close", code => resolve(code === 0 ? undefined : stderr.trim() || `cora init exited with ${code}`));
    });
}

/**
 * Point the scaffold's Users customization at the accounts table when it is
 * not called `users`: the source has a table of that name, and its file
 * replaces the scaffold's.
 */
function renameScaffoldAccounts(target: string, accounts: { table: string; identifier: string }): void {
    const customization = path.join(target, "frontend", "src", "cms", "users.tsx");
    if (!fs.existsSync(customization)) return;
    const source = fs.readFileSync(customization, "utf8")
        .replace("import type { users } from \"../../../backend/schema/users\";", `import type { ${accounts.identifier} } from "../../../backend/schema/${accounts.table}";`)
        .replace("customizeTable<typeof users>(\"users\", {", `customizeTable<typeof ${accounts.identifier}>(${JSON.stringify(accounts.table)}, {\n    name: "Accounts",`);
    fs.writeFileSync(customization, source);
}
