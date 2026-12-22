/**
 * Baselines for every public surface `check:api-surface` does not cover.
 *
 * `check:api-surface` pins the export names of eight entry points. Everything
 * else a project or a caller depends on had no baseline at all: the HTTP
 * routes, the query grammar and the error codes; the headers, cookies, socket
 * frames and database names on the wire; the CLI's commands, flags, JSON error
 * codes and exit codes; the keys of `corabase.json`; the environment variables;
 * and the exports of the admin packages. Removing any of them passed CI.
 *
 * Each surface is rendered from the code, never written by hand, into
 * `contracts/surfaces/<name>.txt`:
 *
 *   - `http`        routes, query parameters and operators, API error codes
 *   - `wire`        headers, cookies, socket frames, database names, webhook deliveries
 *   - `cli`         commands, flags, `--json` error codes, exit codes
 *   - `config`      `corabase.json` key paths, from its published schema
 *   - `env`         every environment variable the shipped code reads
 *   - `sdk`         the client an app holds: every member reachable from what
 *                   `@corabase/client` exports, with parameters and answers
 *   - `authoring`   the same for backend code: `corabase`, what a function, a
 *                   hook, a cron or a job is handed, and the schema builders
 *   - `deprecated`  `@deprecated` aliases TypeScript cannot see: must stay empty
 *   - `exports`     `cms`, `app`, `ui`, `studio`, `server-postgres`, read from
 *                   the built `.d.ts` (`--exports`, after the build)
 *
 * Every surface is enforced (the `enforced` flag below): a removal fails,
 * locally and in CI, until `pnpm write:surfaces` banks it. An addition is
 * written into the baseline by a local run and warned about in CI; `--strict`
 * fails it too. A scanner that finds nothing fails, since it means the gate is
 * checking nothing. A new surface can start with `enforced` off, in report
 * mode, where a removal is written and warned about instead.
 *
 * `deprecated` must stay empty, and fails the moment it is not, locally and in
 * CI, `--write` included: a line is an alias written
 * `/** @deprecated *\/ export { A as B }`, where the tag sits on an export
 * specifier and TypeScript never reads it, so no editor shows the
 * strike-through the tag promises. 1.0 removed every one it listed.
 *
 *     pnpm check:surfaces              # the source-read surfaces
 *     pnpm check:surfaces:exports      # the built exports (after the build)
 *     pnpm write:surfaces              # bank both on purpose
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { RESERVED_QUERY_KEYS } from "../../packages/common/src/data/filter-dialect";
import * as types from "../../packages/types/src/index";
import { REST_TO_CANONICAL } from "../../packages/types/src/types/filter-operators";
import { extractSurface, staleDistMessage, staleTargets } from "./api-surface.mjs";
import { classify } from "./check-api-surface.mjs";
import { collectRoutes } from "./docs-verify/check-endpoint-index.mjs";
import { collectErrorCodes } from "./docs-verify/check-error-codes.mjs";
import { ENV_REGISTRY, FOREIGN_ENV_NAMES } from "./env-registry.mjs";
import { RECORDED_SURFACES, recordedFile } from "./recorded-surface.mjs";
import {
    braced, cliFlags, codeEnvNames, compareSurface, configKeyPaths, decide, deprecatedReexports, docsEnvNames, envRegistryProblems,
    markDeprecatedShortFlag, mustBeEmptyViolations, queryParamNames, parseSurface, renderSurface, sourceFiles, stripComments
} from "./surfaces-lib.mjs";
import type { EnvEntry } from "./surfaces-lib.mjs";
import { readTypeSurface, sourceProgram, surfaceFiles } from "./type-surface.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = path.join(ROOT, "contracts", "surfaces");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const rel = (abs: string) => path.relative(ROOT, abs);

interface Section { name: string; lines: string[] }
interface Surface {
    name: string;
    title: string;
    intro: string;
    /** Report mode while false. Flip per surface once its 1.0 shape is decided. */
    enforced: boolean;
    /** Any line fails, locally and in CI, and `--write` does not bank it. */
    mustBeEmpty?: boolean;
    built?: boolean;
    collect: () => Promise<Section[]> | Section[];
}

/** The packages whose code ships: every `packages/*` with a `src`. */
const PACKAGE_DIRS = fs.readdirSync(path.join(ROOT, "packages"))
    .filter(name => fs.existsSync(path.join(ROOT, "packages", name, "src")))
    .sort();

function nonEmpty(surface: string, section: string, lines: string[]): string[] {
    if (lines.length === 0) {
        throw new Error(`surfaces: ${surface} / ${section} read nothing — the scanner no longer matches the code, so it is checking nothing.`);
    }
    return lines;
}

// ── http ────────────────────────────────────────────────────────────────────

function collectHttp(): Section[] {
    const { routeSpecs, findings } = collectRoutes(ROOT) as { routeSpecs: { method: string; path: string }[]; findings: { kind: string; message: string }[] };
    // A route the scan cannot place is one no baseline would hold. One it knew
    // and that is gone shows below, as the removal it is.
    const unread = findings.filter(finding => finding.kind !== "gone");
    if (unread.length > 0) throw new Error(`the route scan does not cover the server:\n  ${unread.map(finding => finding.message).join("\n  ")}`);
    const routes = routeSpecs.map(r => `${r.method} ${r.path}`);
    // The names a listing skips as filters, and every name a data-API route
    // file reads off the request itself (`?on_conflict=` is no filter's
    // business, and was missing for it).
    const read = new Set(sourceFiles(path.join(ROOT, "packages/server/src/api/rest"))
        .flatMap(file => [...queryParamNames(fs.readFileSync(file, "utf8"))]));
    const query = [
        ...[...new Set([...RESERVED_QUERY_KEYS, ...read])].map(key => `?${key}`),
        ...Object.keys(REST_TO_CANONICAL).map(op => `?<column>=${op}.<value>`)
    ];
    const { codes, families } = collectErrorCodes(ROOT) as {
        codes: Map<string, { statuses: Map<number, string[]> }>;
        families: Map<string, string[]>;
    };
    const errors = [
        ...[...codes].map(([code, { statuses }]) => {
            const list = [...statuses.keys()].sort((a, b) => a - b);
            return list.length ? `${code} ${list.join(" / ")}` : code;
        }),
        ...[...families.keys()].map(prefix => `${prefix}* (family)`)
    ];
    return [
        { name: "routes",
lines: nonEmpty("http", "routes", routes) },
        { name: "query",
lines: nonEmpty("http", "query", query) },
        { name: "errors",
lines: nonEmpty("http", "errors", errors) }
    ];
}

// ── wire ────────────────────────────────────────────────────────────────────

const legacy = (name: string) => /^(x-rebase-|__rb_|rebase_|rebase$|REBASE_)/.test(name) ? `${name} (legacy)` : name;

/**
 * `x-` headers that belong to someone else: a proxy's, a vendor API this code
 * calls, or a browser's own (`x-dns-prefetch-control`, a `<meta http-equiv>` in
 * a saved app's frame). Every other `x-` literal is one Corabase sends or reads.
 */
const FOREIGN_HEADER = /^x-(forwarded-|real-ip$|amz-|github-|dns-prefetch-control$)/;

function collectWire(): Section[] {
    const headers = new Set<string>();
    for (const [key, value] of Object.entries(types)) {
        if (/_HEADER$/.test(key) && typeof value === "string") headers.add(value.toLowerCase());
    }
    const cookies = new Set<string>();
    const database = new Set<string>();
    const keyPrefixes = new Set<string>();
    const sqlFunctions = new Set<string>();
    for (const pkg of PACKAGE_DIRS) {
        for (const file of sourceFiles(path.join(ROOT, "packages", pkg, "src"))) {
            const text = stripComments(fs.readFileSync(file, "utf8"));
            for (const m of text.matchAll(/["'`](x-[a-z0-9-]*[a-z0-9])["'`]/g)) if (!FOREIGN_HEADER.test(m[1])) headers.add(m[1]);
            for (const m of text.matchAll(/["'`](__(?:rb|cora|corabase)_[a-z0-9_]+)["'`]/g)) cookies.add(m[1]);
            // Credentials already handed out start with it, and their readers
            // tell a key from a token by it.
            for (const m of text.matchAll(/["'`](rk_[a-z]*_?)["'`$]/g)) keyPrefixes.add(m[1]);
            // Functions an app's own policies and SQL call by name.
            for (const m of text.matchAll(/CREATE OR REPLACE FUNCTION \$\{CORABASE_SCHEMA\}\.([a-z_]+)\(/g)) sqlFunctions.add(`cora.${m[1]}()`);
            // A name this framework creates in a customer's database: roles,
            // the schema, CDC triggers, publications, notify channels.
            for (const m of text.matchAll(/\bconst\s+[A-Z][A-Z0-9_]*\s*(?::\s*string\s*)?=\s*"((?:cora|rebase)(?:_[a-z0-9_]+)?)"/g)) database.add(m[1]);
        }
    }
    const socket = read("packages/server-postgres/src/websocket.ts");
    const inbound = new Set<string>();
    for (const m of stripComments(socket).matchAll(/\bcase\s+"([A-Za-z_]+)":|\btype\s*===\s*"([A-Za-z_]+)"/g)) inbound.add(m[1] ?? m[2]);
    const outbound = new Set<string>();
    for (const m of stripComments(socket).matchAll(/\btype:\s*"([A-Z][A-Z_]+)"/g)) outbound.add(m[1]);
    const frames = stripComments(read("packages/types/src/types/websockets.ts"));
    for (const m of frames.matchAll(/extends WebSocketMessage\s*\{\s*type:\s*([^;]+);/g)) {
        for (const literal of m[1].matchAll(/"([A-Za-z_]+)"/g)) outbound.add(literal[1]);
    }
    // What a receiver reads and verifies. Its code is another company's, so a
    // name that goes is noticed by nobody here.
    const deliveries = stripComments(read("packages/server/src/services/webhook-service.ts"));
    const delivered = new Set([...deliveries.matchAll(/["'`](X-Webhook-[A-Za-z]+)["'`]/g)].map(m => m[1]));
    const body = /\bpayload:\s*\{([^{}]*)\}/.exec(deliveries)?.[1] ?? "";
    for (const m of body.matchAll(/^\s*([a-z_]+)\s*[:,]/gm)) delivered.add(`body.${m[1]}`);
    return [
        { name: "headers",
lines: nonEmpty("wire", "headers", [...headers].map(legacy)) },
        { name: "cookies and browser storage keys",
lines: nonEmpty("wire", "cookies", [...cookies].map(legacy)) },
        { name: "socket frames in",
lines: nonEmpty("wire", "socket frames in", [...inbound]) },
        { name: "socket frames out",
lines: nonEmpty("wire", "socket frames out", [...outbound]) },
        { name: "database names",
lines: nonEmpty("wire", "database names", [...database].map(legacy)) },
        { name: "SQL functions",
lines: nonEmpty("wire", "SQL functions", [...sqlFunctions]) },
        { name: "webhook delivery",
lines: nonEmpty("wire", "webhook delivery", [...delivered]) },
        { name: "API key prefixes",
lines: nonEmpty("wire", "API key prefixes", [...keyPrefixes]) }
    ];
}

// ── cli ─────────────────────────────────────────────────────────────────────

/** The arguments of the call whose \`(\` is at \`open\`, split at top-level commas. */
function topLevelArguments(source: string, open: number): string[] {
    const args: string[] = [];
    let depth = 0, quote = "", start = open + 1;
    for (let i = open; i < source.length; i++) {
        const ch = source[i];
        if (quote) {
            if (ch === "\\") i++;
            else if (ch === quote) quote = "";
            continue;
        }
        if (ch === '"' || ch === "'" || ch === "`") quote = ch;
        else if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) {
            if (--depth === 0) { args.push(source.slice(start, i)); break; }
        } else if (ch === "," && depth === 1) { args.push(source.slice(start, i)); start = i + 1; }
    }
    return args;
}

async function collectCli(): Promise<Section[]> {
    const cliDir = path.join(ROOT, "packages/cli/src");
    const contract = await import(path.join(cliDir, "cli-contract.ts"));
    const cliTs = read("packages/cli/src/cli.ts");
    const commandList = /const namespacedCommands\s*=\s*\[([^\]]*)\]/.exec(cliTs);
    if (!commandList) throw new Error("surfaces: `namespacedCommands` is no longer a literal in packages/cli/src/cli.ts");
    const commands = new Set([...commandList[1].matchAll(/"([^"]+)"/g)].map(m => `cora ${m[1]}`));

    // A group's subcommands, from the list its dispatch reads.
    for (const m of cliTs.matchAll(/case\s+"([a-z-]+)":\s*return\s*\{\s*subcommands:\s*\(await import\("([^"]+)"\)\)\.([A-Z_]+)/g)) {
        const mod: Record<string, unknown> = await import(path.join(cliDir, `${m[2]}.ts`));
        const list = mod[m[3]];
        if (!Array.isArray(list) || list.length === 0) throw new Error(`surfaces: ${m[3]} in ${m[2]} is not a list of subcommands`);
        for (const sub of list) commands.add(`cora ${m[1]} ${String(sub)}`);
    }
    const cloud: { CLOUD_GROUP_NAMES?: readonly string[]; GROUP_ALIASES?: Record<string, string> } =
        await import(path.join(cliDir, "commands/cloud/index.ts"));
    for (const group of nonEmpty("cli", "cloud groups", [...(cloud.CLOUD_GROUP_NAMES ?? [])])) commands.add(`cora cloud ${group}`);
    for (const [alias, group] of Object.entries(cloud.GROUP_ALIASES ?? {})) commands.add(`cora cloud ${alias} = ${group}`);

    const files = sourceFiles(cliDir, [".ts"]);
    const texts = new Map(files.map(f => [f, fs.readFileSync(f, "utf8")]));
    const resolveNamed = (name: string): string | undefined => {
        for (const text of texts.values()) {
            const clean = stripComments(text);
            const declared = new RegExp(`export\\s+const\\s+${name}\\b[^=]*=\\s*\\{`).exec(clean);
            if (declared) return braced(clean, declared.index + declared[0].length - 1);
        }
        return undefined;
    };
    const flags: string[] = [];
    for (const [file, text] of texts) {
        for (const [command, flag, value] of cliFlags(text, rel(file), resolveNamed)) {
            flags.push(`cora ${command} ${flag} ${value}`);
        }
    }
    // Every cloud command also takes the family's global flags
    // (`parseCloudArgs` merges them in): one line each, not one per command.
    const globalCloud = resolveNamed("GLOBAL_CLOUD_FLAGS");
    if (globalCloud === undefined) throw new Error("surfaces: GLOBAL_CLOUD_FLAGS is no longer exported from the CLI");
    for (const m of globalCloud.matchAll(/"(--?[a-zA-Z][a-zA-Z0-9-]*)"\s*:\s*("[^"]+"|\[[A-Za-z]+\]|[A-Za-z.]+)/g)) {
        flags.push(`cora cloud <any> ${m[1]} ${m[2].replace(/"/g, "")}`);
    }
    const rootFlags = /export const ROOT_FLAGS\s*=\s*\{/.exec(cliTs);
    if (!rootFlags) throw new Error("surfaces: ROOT_FLAGS is no longer declared in packages/cli/src/cli.ts");
    for (const m of braced(cliTs, rootFlags.index + rootFlags[0].length - 1).matchAll(/"(--?[a-z-]+)"\s*:\s*("[^"]+"|[A-Za-z]+)/g)) {
        flags.push(`cora ${m[1]} ${m[2].replace(/"/g, "")}`);
    }

    // The codes and the exit codes are declared once, in the CLI's contract
    // module; the scan below only checks that the code uses nothing else.
    const jsonCodes = new Set<string>();
    const exitCodes = new Set<string>();
    for (const text of texts.values()) {
        const clean = stripComments(text);
        // The two emitters of the JSON error envelope: \`failAsJson(message,
        // code, …)\` and the cloud family's \`fail(message, hint, code)\`. A
        // message or a hint is a sentence; the code is one lowercase word.
        for (const call of clean.matchAll(/\b(?:failAsJson|fail)\(/g)) {
            // The arguments after the first, split at top-level commas: a code
            // is a whole argument (\`"usage"\`, \`code ?? "error"\`), never a
            // word inside a message's template or a ternary.
            for (const arg of topLevelArguments(clean, call.index + call[0].length - 1).slice(1)) {
                const lit = /^(?:[\w.]+\s*\?\?\s*)?"([a-z][a-z0-9]*(?:_[a-z0-9]+)*)"$/.exec(arg.trim());
                if (lit) jsonCodes.add(lit[1]);
            }
        }
        for (const m of clean.matchAll(/\bcode:\s*(?:\w+\s*\?\?\s*)?"([a-z][a-z0-9]*(?:_[a-z0-9]+)*)"/g)) jsonCodes.add(m[1]);
        for (const m of clean.matchAll(/process\.exit(?:Code\s*=\s*|\()\s*(\d+)/g)) exitCodes.add(`exit ${m[1]}`);
    }
    const declaredCodes = new Set<string>(contract.CLI_ERROR_CODES);
    const undeclared = [...jsonCodes].filter(code => !declaredCodes.has(code));
    if (undeclared.length) {
        throw new Error(`surfaces: the CLI raises codes CLI_ERROR_CODES does not list (packages/cli/src/cli-contract.ts): ${undeclared.join(", ")}`);
    }
    const exitValues = new Set<string>(Object.values(contract.ExitCode).map(value => `exit ${value}`));
    const strayExits = [...exitCodes].filter(code => !exitValues.has(code));
    if (strayExits.length) {
        throw new Error(`surfaces: the CLI exits with codes ExitCode does not name (packages/cli/src/cli-contract.ts): ${strayExits.join(", ")}`);
    }
    return [
        { name: "commands",
lines: nonEmpty("cli", "commands", [...commands]) },
        { name: "flags",
lines: nonEmpty("cli", "flags", flags.map(line => markDeprecatedShortFlag(line, contract.CLI_SHORT_FLAGS))) },
        { name: "json error codes",
lines: nonEmpty("cli", "json error codes", [...contract.CLI_ERROR_CODES]) },
        { name: "exit codes",
lines: nonEmpty("cli", "exit codes", Object.entries(contract.ExitCode).map(([name, value]) => `exit ${value} ${name}`)) }
    ];
}

// ── config, env, deprecated ─────────────────────────────────────────────────

function collectConfig(): Section[] {
    const schema = JSON.parse(read("website/public/schemas/corabase.json"));
    return [{ name: "corabase.json",
lines: nonEmpty("config", "corabase.json", configKeyPaths(schema)) }];
}

function collectEnv(): Section[] {
    const problems = envRegistryProblems({
        registry: ENV_REGISTRY,
        foreign: FOREIGN_ENV_NAMES,
        code: codeEnvNames(ROOT),
        docs: docsEnvNames(ROOT)
    });
    if (problems.length > 0) {
        throw new Error(`the environment registry disagrees with the code or the docs:\n  ${problems.join("\n  ")}`);
    }
    const render = (entry: EnvEntry) => legacy(entry.name) + (entry.aliasOf ? ` → ${entry.aliasOf}` : "");
    return (["public", "internal"] as const).map(visibility => ({
        name: visibility,
        lines: nonEmpty("env", visibility, ENV_REGISTRY.filter(entry => entry.visibility === visibility).map(render))
    }));
}

function collectDeprecated(): Section[] {
    const lines: string[] = [];
    for (const pkg of PACKAGE_DIRS) {
        for (const file of sourceFiles(path.join(ROOT, "packages", pkg, "src"))) {
            for (const [alias, target] of deprecatedReexports(fs.readFileSync(file, "utf8"))) {
                lines.push(`@corabase/${pkg}: ${alias} → ${target}`);
            }
        }
    }
    return [{ name: "aliases editors do not see as deprecated",
lines }];
}

// ── exports (built) ─────────────────────────────────────────────────────────

/** The admin packages, and the one driver package, `check:api-surface` does not read. */
const EXPORT_PACKAGES = ["app", "cms", "server-postgres", "studio", "ui"];

function exportTargets(): { pkg: string; dts: string }[] {
    const targets: { pkg: string; dts: string }[] = [];
    for (const name of EXPORT_PACKAGES) {
        const manifest = JSON.parse(read(`packages/${name}/package.json`));
        for (const [sub, entry] of Object.entries<unknown>(manifest.exports ?? {})) {
            const typesPath = typeof entry === "object" && entry !== null
                ? (entry as { types?: unknown }).types ?? ((entry as { import?: { types?: unknown } }).import?.types)
                : undefined;
            if (typeof typesPath !== "string" || !typesPath.endsWith(".d.ts")) continue;
            targets.push({
                pkg: `@corabase/${name}${sub === "." ? "" : sub.slice(1)}`,
                dts: path.posix.join("packages", name, typesPath)
            });
        }
    }
    return targets;
}

function collectExports(): Section[] {
    return exportTargets().map(target => ({
        name: target.pkg,
        lines: nonEmpty("exports", target.pkg, String(extractSurface(target)).split("\n").filter(line => line.trim() && !line.startsWith("#")))
    }));
}

// ── the client and the backend, through their types ─────────────────────────

let typeProgram: ReturnType<typeof sourceProgram> | undefined;

function collectTypes(name: "sdk" | "authoring"): Section[] {
    typeProgram ??= sourceProgram(ROOT, surfaceFiles(ROOT));
    const { entryPoints, types: reached } = readTypeSurface(typeProgram, ROOT, name);
    return [
        { name: "entry points", lines: nonEmpty(name, "entry points", entryPoints) },
        { name: "types", lines: nonEmpty(name, "types", reached) }
    ];
}

/** How a line of `sdk` and `authoring` is read. */
const TYPE_LINES = `
\`X.key?: T\` is a member, \`X.method(a: A, b?: B): R\` a call, one line for each
overload. \`X | T\` is one alternative of a union, \`X = …\` a type only its own
text describes. \`{…}\` is an object with no name, its members on the lines
below under the path to it: \`X.method(options).key\` for a parameter's,
\`X.method().key\` for the answer's. \`X requires a, b\` is what a caller has to
pass, so an option that becomes compulsory changes that line. \`@package/file\`
tells apart two types of one name.`;

// ── runtime exports (built) ─────────────────────────────────────────────────

/** The packages the runtime image supplies to a bundle that is already built. */
const RUNTIME_PACKAGES = ["client", "common", "server", "types", "utils"];

/**
 * What each entry point exports when it is imported, which is more than its
 * types say: a name marked `@internal` leaves the `.d.ts` and stays here, for
 * the bundles built against it. Removing one is a boot failure, not a type error.
 */
async function collectRuntimeExports(): Promise<Section[]> {
    const sections: Section[] = [];
    for (const name of RUNTIME_PACKAGES) {
        const manifest = JSON.parse(read(`packages/${name}/package.json`));
        for (const [sub, entry] of Object.entries<unknown>(manifest.exports ?? {})) {
            const file = typeof entry === "object" && entry !== null && "import" in entry ? entry.import : undefined;
            if (typeof file !== "string" || !file.endsWith(".js")) continue;
            const module: Record<string, unknown> = await import(pathToFileURL(path.join(ROOT, "packages", name, file)).href);
            const label = `@corabase/${name}${sub === "." ? "" : sub.slice(1)}`;
            sections.push({ name: label, lines: nonEmpty("runtime-exports", label, Object.keys(module)) });
        }
    }
    return sections;
}

// ── the surfaces ────────────────────────────────────────────────────────────

const SURFACES: Surface[] = [
    {
        name: "http",
        enforced: true,
        collect: collectHttp,
        title: "HTTP surface: routes, query grammar, error codes.",
        intro: `
Routes are every route the server registers, those behind an option included
(the scan the endpoint index is checked with), held to a booted server's by
packages/server-postgres/test/surface-routes.test.ts. A name a project chooses
(a table, a function, an RPC) is a parameter, and \`*\` is the rest of the path:
/api/data/:parent/:parentId/* is every nested path. Query is the reserved
parameters and the filter operators. Errors are the API error codes with every
status each is raised with.`
    },
    {
        name: "wire",
        enforced: true,
        collect: collectWire,
        title: "Wire names: headers, cookies, socket frames, database names, webhook deliveries.",
        intro: `
Names a deployed client, proxy or database already holds. (legacy) marks a
pre-Corabase spelling that is still written or read.`
    },
    {
        name: "cli",
        enforced: true,
        collect: collectCli,
        title: "CLI surface: commands, flags, --json error codes, exit codes.",
        intro: `
A flag line is \`cora <command> <flag> <type>\`, or \`<flag> <other flag>\` for an
alias. Commands are the dispatch list, each group's subcommands and the cloud
groups.`
    },
    {
        name: "config",
        enforced: true,
        collect: collectConfig,
        title: "corabase.json: every key path the published schema accepts.",
        intro: `
Read from website/public/schemas/corabase.json, the schema editors validate
against. <name> is a key the project chooses.`
    },
    {
        name: "env",
        enforced: true,
        collect: collectEnv,
        title: "Environment variables Corabase reads.",
        intro: `
Rendered from the registry, tooling/scripts/env-registry.mjs, which must hold
every name the code reads (each package's src and the runtime image's
entrypoint) and every name the docs set. Public is what the docs mention and
holds through 1.x; internal is undocumented. → names the variable an older
spelling is an alias of; (legacy) is a REBASE_ name.`
    },
    {
        name: "sdk",
        enforced: true,
        collect: () => collectTypes("sdk"),
        title: "The client SDK: every member reachable from what @corabase/client exports.",
        intro: `
\`client\` is what createCorabaseClient answers. Read from the source with the
compiler, and held to a real client object by
packages/client/test/surface-sdk.test.ts. The admin plane (users, keys, backups,
schema, cron) is outside the 1.0 promise (docs/compatibility.md) and is here so
that a change to it is a decision too.
${TYPE_LINES.trim()}`
    },
    {
        name: "authoring",
        enforced: true,
        collect: () => collectTypes("authoring"),
        title: "Backend code: corabase, and what a function, a hook, a cron or a job is handed.",
        intro: `
Every member reachable from @corabase/server/functions, @corabase/server/schema
and the frozen names of @corabase/server, through the callbacks and options they
take. The driver contract is reached as well: it is outside the 1.0 promise, and
a deployed bundle's driver still meets the image's server through it.
${TYPE_LINES.trim()}`
    },
    {
        name: "deprecated",
        enforced: true,
        mustBeEmpty: true,
        collect: collectDeprecated,
        title: "Deprecated aliases TypeScript does not report. Must stay empty.",
        intro: `
An alias written \`/** @deprecated */ export { Target as Alias }\` carries its tag on
an export specifier, which TypeScript does not read, so no editor marks the
alias deprecated. 1.0 removed every one, and check:surfaces fails when one is
added, locally and in CI: rename the callers instead, or declare the old name
as its own \`const\` or \`type\` with the tag.`
    },
    {
        name: "exports",
        enforced: true,
        built: true,
        collect: collectExports,
        title: "Exports of the admin packages and the Postgres driver.",
        intro: `
Rendered like contracts/server.api.txt, from each entry point's built .d.ts:
\`kind Name { members }\`. check:api-surface guards the runtime packages; these
are the ones it does not read.`
    },
    {
        name: "runtime-exports",
        enforced: true,
        built: true,
        collect: collectRuntimeExports,
        title: "JavaScript exports of the packages the runtime image supplies.",
        intro: `
Every name each entry point exports when imported, the ones hidden from its
types included. A deployed bundle imports these from the image, so a removal
stops it from booting.`
    }
];

// ── run ─────────────────────────────────────────────────────────────────────

/**
 * {@link compareSurface} for a surface written `kind Name { members }`: a member
 * gained is an addition, not the loss of the line it was on.
 */
function compareMembers(baseline: string | null, text: string): { removed: string[]; added: string[] } {
    const { removed, changed, added } = classify(baseline ?? "", text);
    return { removed: [...removed, ...changed], added };
}

const args = process.argv.slice(2);
const write = args.includes("--write");
const strict = args.includes("--strict");
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
const onlyIndex = args.indexOf("--only");
const only = onlyIndex >= 0 ? args[onlyIndex + 1] : undefined;
const wantBuilt = args.includes("--exports") || (write && !args.includes("--source"));
const wantSource = !args.includes("--exports");

const selected = SURFACES.filter(s =>
    (only ? s.name === only : true) && (s.built ? wantBuilt : wantSource)
);
if (selected.length === 0) {
    console.error(`surfaces: nothing selected (${args.join(" ") || "no arguments"}).`);
    process.exit(1);
}
if (selected.some(s => s.built)) {
    const stale = [...new Set([
        ...staleTargets(exportTargets().map(target => ({ ...target, mustHaveMembers: [] }))),
        ...staleTargets()
    ])];
    if (stale.length) {
        console.error(staleDistMessage(stale));
        process.exit(1);
    }
}

const SHOW = 30;
let failed = false;
fs.mkdirSync(OUT, { recursive: true });
for (const surface of selected) {
    const file = path.join(OUT, `${surface.name}.txt`);
    const sections = await surface.collect();
    if (surface.mustBeEmpty) {
        const violations = mustBeEmptyViolations(sections);
        if (violations.length) {
            failed = true;
            console.log(`✗ ${surface.name}: ${violations.length} lines, and it must stay empty`);
            for (const line of violations.slice(0, SHOW)) console.log(`    + ${line}`);
            if (violations.length > SHOW) console.log(`    … and ${violations.length - SHOW} more`);
            console.log(`    Rename the callers and remove the alias, or declare the old name as its own \`const\` or \`type\` with the tag. \`pnpm write:surfaces\` does not bank it.`);
            continue;
        }
    }
    const text = renderSurface({ title: surface.title,
intro: surface.intro,
sections });
    const baseline = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    // Compared with nothing, everything is an addition, and an addition passes:
    // a deleted baseline would unlock the surface without a word.
    if (baseline === null && !write) {
        failed = true;
        console.log(`✗ ${surface.name}: ${rel(file)} does not exist, so nothing holds this surface. Restore it, or bank a new one with \`pnpm write:surfaces\`.`);
        continue;
    }
    const diff = surface.name === "exports" ? compareMembers(baseline, text) : compareSurface(baseline, text);
    const verdict = decide(diff, { enforced: surface.enforced,
ci,
write,
strict });
    const mode = surface.enforced ? "enforced" : "report";
    // A line here is a whole signature, so a new optional argument changes one
    // too: the line that replaced it is what says whether a caller breaks.
    const signatures = surface.name === "sdk" || surface.name === "authoring";
    const lines = text.split("\n").filter(l => l && !l.startsWith("#") && !l.startsWith("## ")).length;

    if (!diff.removed.length && !diff.added.length) {
        if (baseline !== text && !ci) fs.writeFileSync(file, text); // a header-only change
        console.log(`✓ ${surface.name}: ${lines} lines, unchanged (${mode})`);
        continue;
    }
    console.log(`${verdict.fail ? "✗" : "•"} ${surface.name}: ${lines} lines, ${diff.removed.length} removed or changed, ${diff.added.length} added (${mode})`);
    for (const key of diff.removed.slice(0, SHOW)) console.log(`    - ${key}`);
    if (diff.removed.length > SHOW) console.log(`    … and ${diff.removed.length - SHOW} more removed`);
    for (const key of diff.added.slice(0, verdict.fail && !signatures ? 0 : 10)) console.log(`    + ${key}`);
    if ((!verdict.fail || signatures) && diff.added.length > 10) console.log(`    … and ${diff.added.length - 10} more added`);

    if (verdict.bank) {
        fs.writeFileSync(file, text);
        console.log(`    wrote ${rel(file)}: commit it with the change`);
    }
    if (verdict.warn) {
        const removed = diff.removed.length ? ` Removed or changed: ${diff.removed.slice(0, 10).join("; ")}${diff.removed.length > 10 ? "; …" : ""}.` : "";
        console.log(`::warning file=${rel(file)},title=${surface.name} baseline is behind the code::${diff.removed.length} removed or changed, ${diff.added.length} added, not committed. Run \`pnpm write:surfaces\` and commit ${rel(file)}.${removed}`);
    }
    if (verdict.fail) {
        failed = true;
        console.log(`    ${surface.name} is enforced: ${signatures ? "a line gone is a break, and one replaced is a break unless every call that compiled still does" : "a removal is a break"}. Put it back, or bank it on purpose with \`pnpm write:surfaces\`.`);
    }
}
// The surfaces only a running server shows are compared by the tests that record
// them. That their baselines are there needs no server, and is said here too.
for (const name of wantSource ? Object.keys(RECORDED_SURFACES) : []) {
    const baseline = path.join(ROOT, recordedFile(name));
    if (fs.existsSync(baseline) && parseSurface(fs.readFileSync(baseline, "utf8")).size > 0) continue;
    failed = true;
    console.log(`✗ ${name}: ${recordedFile(name)} is missing or empty, so nothing holds this surface. Restore it, or record it with \`pnpm write:surfaces:recorded\`.`);
}
process.exit(failed ? 1 : 0);
