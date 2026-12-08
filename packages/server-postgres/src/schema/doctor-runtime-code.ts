/**
 * `cora doctor`: whether the project can be served without its source.
 *
 * Everything a table says as data is served from its descriptor; code is not.
 * This lists the code the project needs running — its tables' hooks and
 * transforms, the auth table's lifecycle hooks, the global hooks, the storage
 * authorizer, each function and cron file — through `listProjectCode`, or says
 * in one line that there is none.
 *
 * Informational: it never changes doctor's exit code, needs no database, and
 * reads the backend's layout beside the schema directory (`functions/`,
 * `crons/`, `hooks.ts`, `storage.ts`). Tools a backend passes in code
 * (`mcp.tools`) are not visible from here.
 *
 * Lives beside `doctor-cli.ts` rather than inside it because that file runs
 * `main()` on import.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import chalk from "chalk";
import { describeProjectCode, listProjectCode, type ProjectCodeSources } from "@corabase/common";
import type { CompiledTable } from "@corabase/types";
import { loadTables } from "./load-tables";

/**
 * A module the runtime loads from a functions or crons directory: the filter
 * both loaders apply (top level only, `.ts`/`.js`, no test, declaration,
 * dotfile or index).
 */
function isLoadedModule(file: string): boolean {
    return (file.endsWith(".ts") || file.endsWith(".js")) && !file.startsWith(".") &&
        !file.includes(".test.") && !file.endsWith(".d.ts") && file !== "index.ts" && file !== "index.js";
}

/** The module files the runtime loads from `dir`, sorted. */
export function moduleFilesIn(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && isLoadedModule(entry.name))
        .map(entry => entry.name)
        .sort();
}

/** The first of `<base>.ts` / `<base>.js` that exists. */
function moduleAt(base: string): string | undefined {
    return [`${base}.ts`, `${base}.js`].find(candidate => fs.existsSync(candidate));
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * What the backend beside `schemaDir` declares as code, besides its tables:
 * read from its files, importing `hooks` and `storage` to see what they export.
 */
export async function backendCodeSources(schemaDir: string, tables: readonly CompiledTable[]): Promise<ProjectCodeSources> {
    const backendDir = path.dirname(schemaDir);
    const sources: ProjectCodeSources = {
        tables,
        functions: moduleFilesIn(path.join(backendDir, "functions")),
        crons: moduleFilesIn(path.join(backendDir, "crons"))
    };
    const hooksFile = moduleAt(path.join(backendDir, "hooks"));
    if (hooksFile) {
        const mod: unknown = await import(pathToFileURL(hooksFile).href);
        const hooks = isRecord(mod) ? mod.hooks : undefined;
        if (isRecord(hooks)) sources.globalHooks = Object.keys(hooks).filter(name => typeof hooks[name] === "function");
    }
    const storageFile = moduleAt(path.join(backendDir, "storage"));
    if (storageFile) {
        const mod: unknown = await import(pathToFileURL(storageFile).href);
        sources.storageAuthorize = isRecord(mod) && typeof mod.storageAuthorize === "function";
    }
    return sources;
}

/** The section, as printed. */
export function formatRuntimeCode(lines: readonly string[]): string[] {
    const [headline, ...entries] = lines;
    if (entries.length === 0) return ["", chalk.green(`  ✓ ${headline}`)];
    return ["", chalk.bold(`  ${headline}`), ...entries.map(entry => chalk.gray(`  ${entry}`))];
}

/**
 * Print the section for the project at `schemaDir`. Never throws and never
 * fails the run: a section that could not be worked out says so in one grey
 * line.
 */
export async function runRuntimeCodeReport(schemaDir: string): Promise<void> {
    try {
        const tables = await loadTables(schemaDir);
        const entries = listProjectCode(await backendCodeSources(schemaDir, tables));
        for (const line of formatRuntimeCode(describeProjectCode(entries))) console.log(line);
    } catch (err) {
        console.log(chalk.gray(`  ⏭ Code this project needs running: not listed (${err instanceof Error ? err.message : String(err)})`));
    }
}
