import path from "path";
import fs from "fs";
import { execSync } from "child_process";
import { randomBytes } from "crypto";
import { createRequire } from "module";
import { pathToFileURL } from "url";
import chalk from "chalk";
import { isCorabaseIndexName } from "./schema/table-index";
import type { GeneratedColumnDependency } from "./schema/generated-column-conflicts";
import { readSqlFiles, type SqlFilesPlan } from "./schema/sql-files";
import { applySqlFilesOn, pgClientSqlFilesSession } from "./schema/sql-files-apply";
import type { ColumnDependent } from "./schema/column-dependents-sql";
import type { LiveColumnSetting } from "./schema/plan-removals";
import type { ChangedSearchColumn } from "./schema/search-column";
import type { RefusedScratchType, ScratchType } from "./schema/scratch-types";
import type { LiveVectorColumn, RemovedVectors } from "./schema/removed-vectors";
import type { PushTransactionContext } from "./schema/push-transaction";
import { COLUMN_TYPES_SQL, type ExistingColumnType } from "./schema/destructive-sql";
import { UNDECLARABLE_CONSTRAINTS_SQL, undeclaredConstraintExcludes, type ExistingConstraint } from "./schema/undeclarable-constraints";
import { CATALOGUE_OBJECTS_SQL, outOfScopeStatements, takenNames, unusedTypeExcludes, type CatalogueObject } from "./schema/plan-scope";
import { atlasExcludePattern, excludePatternParts, sparingColumns } from "./schema/atlas-exclude";
import { out, outWarn } from "./cli-output";
import type { ScratchCreation } from "./cli-scratch-database";
import { CORABASE_SCHEMA, LEGACY_CORABASE_SCHEMA, type CompiledTable, type TableDescriptor } from "@corabase/types";
import { resolveTableJunctions, withheldTablesIn } from "@corabase/common";
import { moduleDir as __helpersDirname } from "./module-dir";
import { generatedSqlDir } from "./generated-sql";



/**
 * Why is a dependency's binary missing — never installed, or installed with its
 * build script blocked?
 *
 * These need opposite advice, and getting it wrong is not a cosmetic miss. pnpm
 * 10+ refuses to run a dependency's lifecycle scripts unless it is allowlisted
 * (`pnpm.onlyBuiltDependencies`, or `allowBuilds` in `pnpm-workspace.yaml`).
 * `@ariga/atlas` downloads its platform binary in `preinstall`, so a blocked
 * script leaves a state that looks like a successful install: the package is on
 * disk with its `install.js` and `package.json`, `node_modules/.bin` is empty,
 * the install exits 0, and the only signal is `ERR_PNPM_IGNORED_BUILDS` several
 * screens up.
 *
 * Telling somebody in that state to install the package again sends them round
 * the same loop forever — the add succeeds, the script is blocked again,
 * nothing changes. Verified by doing it: `pnpm add @ariga/atlas` into a bare
 * project yields exactly this, three "Failed to create bin … ENOENT" warnings
 * and no binary.
 *
 * Resolution is attempted from the user's project first and this package
 * second, matching the order {@link resolveLocalBin} searches — the driver may
 * be installed a level up from where the command runs.
 */
export type ProjectPackageManager = "pnpm" | "npm" | "yarn" | "bun" | "unknown";

/**
 * Which package manager installed this project, read off its lockfile.
 *
 * Every remedy for a blocked build script is package-manager specific, and
 * naming the wrong one is the same failure as naming none: `pnpm approve-builds`
 * is not a thing an npm user can run, and `pnpm.onlyBuiltDependencies` is a key
 * npm does not read. This existed as a pnpm-only message for long enough that
 * npm 12 — which blocks dependency lifecycle scripts by default, the way pnpm 10
 * does — could ship and leave every npm reader three unfollowable commands deep.
 *
 * The lockfile, not `npm_config_user_agent`: the question is how the project's
 * `node_modules` was built, not which binary happens to be invoking us. Walks up
 * because commands run from `backend/` in a scaffolded project, and the lockfile
 * is at the workspace root.
 */
export function detectProjectPackageManager(startDir: string = process.cwd()): ProjectPackageManager {
    const lockfiles: Array<[string, ProjectPackageManager]> = [
        ["pnpm-lock.yaml", "pnpm"],
        ["bun.lock", "bun"],
        ["bun.lockb", "bun"],
        ["yarn.lock", "yarn"],
        ["package-lock.json", "npm"]
    ];

    let dir = path.resolve(startDir);
    while (true) {
        for (const [file, manager] of lockfiles) {
            if (fs.existsSync(path.join(dir, file))) return manager;
        }
        const parent = path.dirname(dir);
        if (parent === dir) return "unknown";
        dir = parent;
    }
}

/**
 * How to let `@ariga/atlas` run its `preinstall`, in the reader's own package
 * manager.
 *
 * Returns the lines to print after "the binary is missing but the package is
 * installed". Kept next to {@link detectProjectPackageManager} so the two move
 * together, and returned rather than printed so it can be asserted on.
 */
export function describeBuildScriptRemedy(
    packageName: string,
    manager: ProjectPackageManager = detectProjectPackageManager()
): string[] {
    switch (manager) {
        case "npm":
            // npm 12 blocks dependency install scripts unless the root
            // package.json allowlists them. `cora init` scaffolds the entry;
            // a project that predates it, or one that vendored its own
            // package.json, needs to add it.
            return [
                `    npm install-scripts approve ${packageName}`,
                "",
                "  or, to record it in the project (what `cora init` scaffolds):",
                "",
                "    // package.json",
                `    "allowScripts": { "${packageName}": true }`,
                "",
                "  Then re-run `npm install`."
            ];
        case "yarn":
            return [
                "    // .yarnrc.yml",
                "    enableScripts: true",
                "",
                "  Then re-run `yarn install`."
            ];
        case "bun":
            return [
                "    // package.json",
                `    "trustedDependencies": ["${packageName}"]`,
                "",
                "  Then re-run `bun install`."
            ];
        case "pnpm":
        default:
            return [
                "    pnpm approve-builds",
                "",
                "  or, to record it in the project (what `cora init` scaffolds):",
                "",
                "    // package.json",
                `    "pnpm": { "onlyBuiltDependencies": ["${packageName}"] }`,
                "",
                "  Then re-run `pnpm install`."
            ];
    }
}

/**
 * "Install again, from scratch", in the reader's own package manager.
 *
 * For the `bin-link-missing` state: the tree is half-written, and re-resolving
 * it is what recreates the `.bin` shim. `--force` on pnpm is what makes it
 * relink rather than decide the tree is already up to date.
 */
export function describeReinstallCommand(
    manager: ProjectPackageManager = detectProjectPackageManager()
): string {
    switch (manager) {
        case "npm": return "rm -rf node_modules && npm install";
        case "yarn": return "yarn install --force";
        case "bun": return "rm -rf node_modules && bun install";
        case "pnpm":
        default: return "pnpm install --force";
    }
}

/**
 * The workspace member a command runs in, relative to the workspace's root —
 * `backend` in a scaffolded project — or null at that root and outside any
 * workspace.
 *
 * The member is the nearest directory at or above `startDir` holding a
 * `package.json`; the root is the nearest one above it holding a
 * `pnpm-workspace.yaml`, or a `package.json` that declares `workspaces`.
 */
export function workspaceMemberDir(startDir: string = process.cwd()): string | null {
    let member = path.resolve(startDir);
    while (!fs.existsSync(path.join(member, "package.json"))) {
        const parent = path.dirname(member);
        if (parent === member) return null;
        member = parent;
    }
    for (let dir = path.dirname(member); ; dir = path.dirname(dir)) {
        if (isWorkspaceRoot(dir)) return path.relative(dir, member).split(path.sep).join("/");
        if (path.dirname(dir) === dir) return null;
    }
}

function isWorkspaceRoot(dir: string): boolean {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return true;
    try {
        const manifest: unknown = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
        return typeof manifest === "object" && manifest !== null && "workspaces" in manifest;
    } catch {
        return false;
    }
}

/**
 * `add <pkg>` as a dev dependency, in the reader's own package manager, typed
 * from the project root: into `workspaceDir` when the command runs in a
 * workspace member, where a bare `pnpm add -D` at the root refuses with
 * `ERR_PNPM_ADDING_TO_ROOT`.
 */
export function describeDevAddCommand(
    packageName: string,
    manager: ProjectPackageManager = detectProjectPackageManager(),
    workspaceDir: string | null = workspaceMemberDir()
): string {
    const dir = workspaceDir === null ? null : shellWord(workspaceDir);
    switch (manager) {
        case "npm": return dir ? `npm install -D ${packageName} -w ${dir}` : `npm install -D ${packageName}`;
        case "yarn": return dir ? `yarn --cwd ${dir} add -D ${packageName}` : `yarn add -D ${packageName}`;
        case "bun": return dir ? `bun add -d ${packageName} --cwd ${dir}` : `bun add -d ${packageName}`;
        case "pnpm":
        default: return dir ? `pnpm --dir ${dir} add -D ${packageName}` : `pnpm add -D ${packageName}`;
    }
}

/**
 * The Atlas release Windows readers are sent: the floor of the scaffold's
 * `@ariga/atlas` range. The npm package's version is the Atlas version — its
 * `install.js` passes it to atlasgo.sh as `ATLAS_VERSION` — so Linux and macOS
 * get the newest 1.x the range resolves to (1.3.10 on 2026-11-16) and this is
 * the oldest release that range accepts. A pinned URL keeps the advice
 * reproducible; `tooling/scripts/check-templates.mjs` holds it to the range.
 */
export const ATLAS_WINDOWS_VERSION = "1.4.4";

/**
 * How to install Atlas on Windows, as lines for the terminal.
 *
 * `@ariga/atlas` ships Linux and macOS builds only — on Windows its
 * `preinstall` exits "Unsupported platform", so nothing an install command can
 * do will put Atlas in `node_modules/.bin`, and the npm advice below it is a
 * loop. Atlas does publish a Windows binary; `resolveLocalBin` finds it through
 * `where atlas` once it is on PATH. Only x64 is built: Windows on Arm runs it
 * under emulation.
 */
export function describeAtlasWindowsInstall(version: string = ATLAS_WINDOWS_VERSION): string[] {
    const url = `https://release.ariga.io/atlas/atlas-windows-amd64-v${version}.exe`;
    return [
        "  The @ariga/atlas npm package has no Windows build, so it cannot install here.",
        "  Install Atlas's own Windows binary instead. In PowerShell:",
        "",
        "    $dir = \"$env:LOCALAPPDATA\\Programs\\atlas\"",
        "    New-Item -ItemType Directory -Force $dir | Out-Null",
        `    Invoke-WebRequest ${url} -OutFile "$dir\\atlas.exe"`,
        "    [Environment]::SetEnvironmentVariable(\"Path\", [Environment]::GetEnvironmentVariable(\"Path\", \"User\") + \";$dir\", \"User\")",
        "",
        "  Then open a new terminal, check it with `atlas version`, and run the command again.",
        "  Only `db push`, `db generate` and `db migrate` need Atlas; `cora dev` does not.",
        "  Guide: https://corabase.dev/docs/getting-started/windows/"
    ];
}

/** A path as one shell word: as it is when it needs no quoting, single-quoted otherwise. */
const shellWord = (value: string): string =>
    /^[\w./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;

/**
 * Why a dependency's binary is not on `PATH`.
 *
 * `bin-link-missing` is the third state, and the reason this is not a boolean.
 * The `preinstall` did run and the binary IS on disk — only the
 * `node_modules/.bin` shim that points at it is absent. pnpm produces exactly
 * that when it writes the link before the script that creates the target
 * ("Failed to create bin … ENOENT"), and so does a tree copied without its
 * symlinks. Telling that reader their build scripts are blocked sends them to
 * `approve-builds`, which does nothing, because nothing is blocked.
 */
export type MissingBinDiagnosis = "not-installed" | "build-script-blocked" | "bin-link-missing";

/**
 * Where a package's own manifest lives, or null if it is not installed here.
 *
 * `package.json` rather than the package root: a package with an `exports` map
 * that omits `.` is unresolvable by name even when it is perfectly installed,
 * which would misreport it as absent.
 */
function resolvePackageManifest(packageName: string): string | null {
    const bases = [
        pathToFileURL(path.join(process.cwd(), "package.json")),
        pathToFileURL(path.join(__helpersDirname, "package.json"))
    ];
    for (const base of bases) {
        try {
            return createRequire(base).resolve(`${packageName}/package.json`);
        } catch {
            // Try the next base.
        }
    }
    return null;
}

/**
 * The binaries a package's own manifest declares, as absolute paths.
 *
 * `bin` is a string for a single binary named after the package, or a map.
 * Both forms appear in the wild and `@ariga/atlas` uses the map.
 */
export function declaredBinaries(manifestPath: string): string[] {
    let manifest: { name?: string; bin?: string | Record<string, string> };
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as typeof manifest;
    } catch {
        return [];
    }
    const dir = path.dirname(manifestPath);
    if (typeof manifest.bin === "string") return [path.resolve(dir, manifest.bin)];
    if (manifest.bin && typeof manifest.bin === "object") {
        return Object.values(manifest.bin)
            .filter((target): target is string => typeof target === "string")
            .map(target => path.resolve(dir, target));
    }
    return [];
}

export function diagnoseMissingBin(packageName: string): MissingBinDiagnosis {
    const manifestPath = resolvePackageManifest(packageName);
    if (!manifestPath) return "not-installed";

    // Installed — but "installed" was the whole verdict, and it is not enough.
    // `@ariga/atlas` downloads its platform binary in `preinstall`, so a blocked
    // script leaves the package on disk with its `install.js` and manifest and
    // no binary: the state this branch was written for. It is NOT the state of
    // a tree whose binary exists and whose `.bin` shim does not, and those two
    // need opposite advice. Ask the manifest which file the binary is, and look.
    const binaries = declaredBinaries(manifestPath);
    if (binaries.length === 0) return "build-script-blocked";
    return binaries.some(file => fs.existsSync(file)) ? "bin-link-missing" : "build-script-blocked";
}

export function resolveLocalBin(binName: string): string | null {
    // Try to find node_modules/.bin upwards from __helpersDirname first (package-relative)
    let dir = __helpersDirname;
    while (true) {
        const candidate = path.join(dir, "node_modules", ".bin", binName);
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }

    let cwd = process.cwd();
    // Try to find node_modules/.bin upwards from process.cwd()
    while (true) {
        const candidate = path.join(cwd, "node_modules", ".bin", binName);
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(cwd);
        if (parent === cwd) break;
        cwd = parent;
    }
    // Fall back to globally installed binary via which/where
    try {
        const cmd = process.platform === "win32" ? `where ${binName}` : `which ${binName}`;
        const globalPath = execSync(cmd, { encoding: "utf-8" }).trim().split("\n")[0].trim();
        if (globalPath && fs.existsSync(globalPath)) return globalPath;
    } catch {
        // not found globally
    }
    return null;
}

/**
 * The tables Atlas may manage: every declared table (a view is Corabase's to
 * create and drop, `views.sql`, never Atlas's) and every junction, as
 * `schema.table`.
 */
export function getTableIncludesFromTables(descriptors: readonly TableDescriptor[]): string[] {
    // The include list is the inverse of {@link getTableExcludes}: a name on it
    // is a name Atlas is allowed to drop.
    const includes: string[] = [];
    for (const descriptor of descriptors) {
        if (descriptor.kind === "view") continue;
        includes.push(`${descriptor.schema}.${descriptor.table}`);
    }
    // Junctions where they are created — `public`, whatever schema either
    // endpoint is in. Qualifying one with an endpoint's schema left the real
    // junction excluded, invisible to Atlas, and planned for creation again.
    for (const junction of resolveTableJunctions(descriptors).values()) {
        includes.push(`${junction.schema}.${junction.table}`);
    }

    return Array.from(new Set(includes));
}

export async function getTableIncludes(schemaDir: string): Promise<string[]> {
    return getTableIncludesFromTables((await tablesIn(schemaDir)).map(table => table.descriptor));
}

/**
 * The project's tables, for the Atlas-facing helpers below.
 *
 * Through the one loader every driver command uses (`loadTables`), and fatal
 * like it: these helpers decide what Atlas may touch, and a table dropped from
 * the answer because its module failed to import is a table Atlas is told to
 * leave alone — or, for the includes, one it plans to drop. Imported on first
 * use, so a command that never reaches here does not load the server package.
 */
async function tablesIn(schemaDir: string): Promise<CompiledTable[]> {
    const { loadTables } = await import("./schema/load-tables");
    return loadTables(schemaDir);
}

/**
 * The app database connections this process has open, by URL — one each.
 *
 * `cora db push` used to open a connection per step: the auth bootstrap, the
 * connectivity probe, each catalogue read behind the Atlas excludes, the
 * column types, the generated-column edges, and then every post-step — RLS
 * lock, auth tables, vector, search, triggers, policies, reconcile, role,
 * legacy schema. 18 of them on a push that changed nothing. Locally each costs
 * a few milliseconds; against a hosted Postgres over TLS a connect is four or
 * five round trips (TCP, TLS 1.3, startup, SCRAM twice) — about 4 s of every
 * push at 40 ms, and more on a serverless database that wakes per connection.
 *
 * Opened on first use and closed by {@link closeAppClients} when the command
 * ends. The scratch database Atlas plans in is created and dropped through the
 * `postgres` database, on a connection of its own: it is not this one.
 */
const appClients = new Map<string, Promise<PgClient>>();

type PgClient = import("pg").Client;

/**
 * How long a command waits for the server to answer. Without one a connection
 * no firewall lets through waits for the operating system's own, over a
 * minute, at every step. Long enough for a database that scaled to zero.
 */
const CONNECT_TIMEOUT_MS = 30_000;

/**
 * {@link CONNECT_TIMEOUT_MS}, or what `connect_timeout` in the URL says: whole
 * seconds, and 0 for no limit, as every PostgreSQL tool reads it. The `pg`
 * driver does not read it at all.
 */
export function connectTimeoutMs(databaseUrl: string): number {
    const asked = /[?&]connect_timeout=(-?\d+)(?:&|#|$)/.exec(databaseUrl)?.[1];
    if (asked === undefined) return CONNECT_TIMEOUT_MS;
    // A timer takes 2^31-1 ms at most, and fires at once above it.
    return Math.min(Math.max(Number(asked), 0) * 1000, 2 ** 31 - 1);
}

async function openAppClient(databaseUrl: string, connectionTimeoutMillis = connectTimeoutMs(databaseUrl)): Promise<PgClient> {
    const open = appClients.get(databaseUrl);
    if (open) return open;
    const opening = (async () => {
        const { Client } = await import("pg");
        const client = new Client({
            connectionString: databaseUrl,
            connectionTimeoutMillis
        });
        // A connection can die while it sits idle between steps — Atlas runs
        // for seconds with this one open. Unheard, that `error` is an uncaught
        // exception and kills the process; heard, the next step opens another,
        // and a step running on it fails with its own error, as before.
        const forget = (): void => {
            if (appClients.get(databaseUrl) === opening) appClients.delete(databaseUrl);
        };
        client.on("error", forget);
        client.on("end", forget);
        await client.connect();
        // A policy, a default or a predicate is read back in the session's
        // spelling, and compared with what the server read on its own.
        const { VALUE_FORMATS_STATEMENT } = await import("./connection");
        try {
            await client.query(VALUE_FORMATS_STATEMENT);
        } catch (err) {
            await client.end().catch(() => undefined);
            throw err;
        }
        return client;
    })();
    appClients.set(databaseUrl, opening);
    try {
        return await opening;
    } catch (err) {
        // Not kept: the next step tries again, and reports its own failure the
        // way it did when every step connected for itself.
        appClients.delete(databaseUrl);
        throw err;
    }
}

/**
 * Run one step on this process's connection to the app database.
 *
 * Every step leaves the session as it found it, which is what a connection of
 * its own used to guarantee by being closed. None of them sets anything for
 * the session — `SET LOCAL` inside their own transaction, or `RESET` — and one
 * that fails part-way through a transaction it opened is rolled back here, so
 * the next step does not meet `current transaction is aborted`.
 */
export async function withAppClient<T>(
    databaseUrl: string,
    step: (client: PgClient) => Promise<T>
): Promise<T> {
    const client = await openAppClient(databaseUrl);
    try {
        return await step(client);
    } catch (err) {
        // Outside a transaction this is a warning Postgres sends and nobody
        // reads; on a dead connection it fails too, which changes nothing.
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
    }
}

/**
 * Run `work` — schema changes made on this database, by Atlas on connections
 * of its own or by the steps here — with the compatibility views over the
 * tables that moved to `cora` lifted around it (`withCompatViewsLifted`), the
 * lock held on this process's connection. A no-op wrapper on a database that
 * never moved.
 */
export async function withCompatViewsLiftedAt<T>(databaseUrl: string, work: () => Promise<T>): Promise<T> {
    const { withCompatViewsLifted } = await import("./schema/legacy-schema");
    // The connection is looked up per statement, not held: on the managed
    // database `runAtlas` lets go of this process's connections while Atlas
    // runs (one session every connection shares, so the lock goes nowhere),
    // and the views are put back on the one opened after it. Elsewhere it is
    // the same connection throughout, which is the one holding the lock.
    return withCompatViewsLifted(
        async (text) => (await (await openAppClient(databaseUrl)).query<Record<string, unknown>>(text)).rows,
        work
    );
}

/** Lets the next process provision, when this one holds the lock. */
let releaseHeldLock: (() => Promise<void>) | null = null;

/**
 * Take the lock a boot, a push and a migrate share, until
 * {@link releaseProvisioningLock} or the end of the command. See
 * `schema/provisioning-lock.ts`.
 */
export async function takeProvisioningLock(databaseUrl: string, purpose: string): Promise<void> {
    if (releaseHeldLock) return;
    const { holdProvisioningLock } = await import("./schema/provisioning-lock");
    releaseHeldLock = await holdProvisioningLock({ connectionString: databaseUrl }, {
        purpose,
        warn: message => outWarn(chalk.yellow(`  ⚠️  ${message}`)),
        servesWork: withinMs => appClientServed(databaseUrl, withinMs)
    });
}

/**
 * Whether this process's connection, which the steps after this run on, is
 * served now. The question left waiting is answered once the lock is given
 * back, before the next step's.
 */
async function appClientServed(databaseUrl: string, withinMs: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const answered = openAppClient(databaseUrl, withinMs).then(client => client.query("SELECT 1")).then(() => true, () => false);
    const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), withinMs); });
    try {
        return await Promise.race([answered, late]);
    } finally {
        clearTimeout(timer);
    }
}

/** Give the lock back early: nobody should wait on a question to a person. */
export async function releaseProvisioningLock(): Promise<void> {
    const release = releaseHeldLock;
    releaseHeldLock = null;
    await release?.();
}

/** Close every connection {@link withAppClient} opened. Called once, as the command ends. */
export async function closeAppClients(): Promise<void> {
    await releaseProvisioningLock();
    const open = [...appClients.values(), ...scratchHolders.values()];
    appClients.clear();
    scratchHolders.clear();
    await Promise.all(open.map(async opening => {
        try {
            await (await opening).end();
        } catch {
            // Already gone, or never connected: nothing to close.
        }
    }));
}

/**
 * Names the empty database Atlas plans against, instead of `<db>_dev_diff`.
 *
 * The derived one is made with `CREATE DATABASE` beside the real database,
 * which assumes a server that holds more than one. PGlite — the managed
 * development database — serves exactly one: the CREATE succeeds and creates
 * nothing, so Atlas connected straight back to the database it was comparing
 * and refused it as "not clean". `cora db push` on the managed database now
 * starts a second, throwaway PGlite and names it here. Anyone can name their
 * own the same way; a named database is neither created nor dropped.
 */
export const ATLAS_DEV_URL_ENV = "CORABASE_ATLAS_DEV_URL";

/**
 * The database Atlas replays the desired schema into: the one
 * {@link ATLAS_DEV_URL_ENV} names (`named: true` — not ours to create or
 * drop), else `<db>_dev_diff`.
 */
export function atlasDevDatabaseUrl(
    databaseUrl: string,
    env: Readonly<Record<string, string | undefined>>
): { url: string; named: boolean } {
    const named = env[ATLAS_DEV_URL_ENV]?.trim();
    if (!named) return { url: getDevDatabaseUrl(databaseUrl), named: false };
    if (named === databaseUrl.trim()) {
        // Atlas would replay the schema into the database it is about to change.
        throw new Error(
            `${ATLAS_DEV_URL_ENV} names the same database as DATABASE_URL. It must be a separate, empty ` +
            "database that Atlas may fill and clear."
        );
    }
    return { url: named, named: true };
}

export function getDevDatabaseUrl(databaseUrl: string): string {
    try {
        return scratchUrl(databaseUrl, databaseNameOf(databaseUrl), SCRATCH_SUFFIX);
    } catch {
        return databaseUrl + SCRATCH_SUFFIX;
    }
}

const SCRATCH_SUFFIX = "_dev_diff";

/** The database a URL names, as the server knows it: a space is `%20` in the URL alone. */
function databaseNameOf(url: string): string {
    return decodeURIComponent(new URL(url).pathname.slice(1));
}

/**
 * `databaseUrl` with the database `<name><suffix>`, the name cut to leave room
 * for the suffix. Postgres cuts a name at 63 bytes itself, from the end: beside
 * a database of 63 the "scratch" one was that same database.
 */
function scratchUrl(databaseUrl: string, name: string, suffix: string): string {
    let base = name;
    while (Buffer.byteLength(base + suffix) > 63) base = Array.from(base).slice(0, -1).join("");
    const parsed = new URL(databaseUrl);
    parsed.pathname = `/${encodeURIComponent(base + suffix)}`;
    return parsed.toString();
}

/**
 * Written on a scratch database this CLI made, so that a later command can
 * tell one a stopped command left from one somebody made by hand.
 */
const SCRATCH_DATABASE_NOTE = "Made by cora for one command, to plan schema changes in. Safe to drop.";

/**
 * Create the scratch database Atlas plans against, and say what happened.
 *
 * Atlas needs a `--dev-url` — an empty database it can build the desired state
 * in — and this makes `<db>_dev_diff` next to the real one. A failure is
 * returned, not thrown and not swallowed: `ScratchDatabase` falls back to an
 * empty database from elsewhere, or stops with {@link describeDevDatabaseFailure}.
 * Left to Atlas, it is `postgres: querying system variables: pq: database
 * "app_dev_diff" does not exist (3D000)` — the symptom, four frames
 * downstream of the cause, with the cause thrown away.
 *
 * The cause is almost always `42501`: `CREATE DATABASE` is a privilege managed
 * providers do not grant, and a Corabase Cloud tenant's role owns its one
 * database and may create no other.
 *
 * One that is there with our note on it was left by a command that was stopped
 * — Ctrl-C, a kill — and may be half filled, which Atlas refuses ("connected
 * database is not clean") on every push from then on. It is made again.
 *
 * Unless a command is planning in it now. Each holds a lock on the name it
 * uses, for as long as it runs and no longer, and one that finds the name
 * taken plans in a database of its own beside it: two in one database took it
 * away from under each other.
 */
export async function createDevDatabase(databaseUrl: string, devDatabaseUrl: string): Promise<ScratchCreation> {
    let client: PgClient | undefined;
    try {
        client = await maintenanceClient(databaseUrl);
        const name = databaseNameOf(devDatabaseUrl);
        const free = await lockScratchName(client, name);
        const { rows: [there] } = await client.query<{ note: string | null }>(
            "SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = $1", [name]
        );
        if (there && there.note !== SCRATCH_DATABASE_NOTE) return { kind: "existed" };
        // Refused where another role made it, or somebody is looking into it.
        const ours = free && (!there || await client.query(`DROP DATABASE ${quoteName(name)}`).then(() => true, () => false));
        const made = ours
            ? devDatabaseUrl
            : scratchUrl(databaseUrl, databaseNameOf(databaseUrl), `_${randomBytes(3).toString("hex")}${SCRATCH_SUFFIX}`);
        await makeScratchDatabase(client, made);
        scratchHolders.set(made, client);
        client = undefined;
        return ours ? { kind: "created" } : { kind: "created", devDatabaseUrl: made };
    } catch (error) {
        return { kind: "failed", error };
    } finally {
        await client?.end().catch(() => undefined);
    }
}

/** The connection each scratch database was made on, which holds the lock on its name. */
const scratchHolders = new Map<string, PgClient>();

/** A database is created and dropped from another one. */
async function maintenanceClient(databaseUrl: string): Promise<PgClient> {
    const { Client } = await import("pg");
    const parsed = new URL(databaseUrl);
    parsed.pathname = "/postgres";
    const client = new Client({ connectionString: parsed.toString(), connectionTimeoutMillis: connectTimeoutMs(databaseUrl) });
    client.on("error", () => undefined);
    await client.connect();
    return client;
}

/** "crsd" in ASCII: the advisory lock class of the scratch database names. */
const SCRATCH_LOCK_CLASS = 1668445028;

/** Whether no other command is using the scratch database of this name. Held until `client` closes. */
async function lockScratchName(client: PgClient, name: string): Promise<boolean> {
    const { rows } = await client.query<{ held: boolean }>("SELECT pg_try_advisory_lock($1, hashtext($2)) AS held", [SCRATCH_LOCK_CLASS, name]);
    return rows[0]?.held === true;
}

async function makeScratchDatabase(client: PgClient, url: string): Promise<void> {
    const name = databaseNameOf(url);
    await client.query(`CREATE DATABASE ${quoteName(name)}`);
    await client.query(`COMMENT ON DATABASE ${quoteName(name)} IS '${SCRATCH_DATABASE_NOTE}'`);
    out(chalk.gray(`  ✓ Created validation database "${name}"`));
}

const quoteName = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;

/**
 * Why the scratch database could not be made, and every way to supply one.
 *
 * Exported for its test: the `42501` branch is the one that matters and it
 * cannot be provoked without a non-superuser role.
 *
 * @param role the role the push connects as (DATABASE_URL's user), for the
 *        SQL an admin can paste.
 * @param fallbackError why the CLI, asked for a throwaway database instead,
 *        could not start one.
 */
export function describeDevDatabaseFailure(err: unknown, devDbName: string, role?: string, fallbackError?: string): string {
    const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
    const message = err instanceof Error ? err.message : String(err);
    const who = `"${(role || "<role>").replace(/"/g, "\"\"")}"`;

    const lines = [
        chalk.red(`  ✗ Atlas plans every change in an empty database, and "${devDbName}" could not be created: ${message}`)
    ];
    if (code === "42501") {
        lines.push(chalk.gray(`     The role ${who} may not create databases, a privilege most managed providers withhold.`));
    }
    if (fallbackError) {
        lines.push(chalk.gray(`     cora could not start a throwaway local one either: ${fallbackError}`));
    }
    lines.push(chalk.gray(
        "     Any one of these lets it plan:\n" +
        `       • point ${ATLAS_DEV_URL_ENV} at an empty Postgres database Atlas may fill and clear,\n` +
        "         such as a local one (docker run -d -p 5433:5432 -e POSTGRES_PASSWORD=dev postgres:17);\n" +
        `       • have an admin create it once:  CREATE DATABASE "${devDbName}" OWNER ${who};\n` +
        `       • or let the role create it:     ALTER ROLE ${who} CREATEDB;`
    ));

    return lines.join("\n");
}

/**
 * Drop the scratch database again, after the command that needed it succeeded.
 *
 * It is a full copy of the schema — no rows, but every table, type and index —
 * and it was left behind per target forever. The only notice anyone got was
 * `cora db branch prune` reporting "3 Atlas scratch database(s) left over
 * from db push", and on a provider that bills per database it is a silent cost.
 *
 * Deliberately NOT called on the failure path: after a failed push the scratch
 * database holds the state Atlas was planning against, which is the one thing
 * worth inspecting.
 */
export async function dropDevDatabase(databaseUrl: string, devDatabaseUrl: string): Promise<void> {
    const holder = scratchHolders.get(devDatabaseUrl);
    scratchHolders.delete(devDatabaseUrl);
    try {
        const name = databaseNameOf(devDatabaseUrl);
        // The connection may not have lived as long as the command, and then
        // the name was anybody's to take.
        const held = await holder?.query("SELECT 1").then(() => true, () => false) ?? false;
        const client = holder && held ? holder : await maintenanceClient(databaseUrl);
        try {
            if (!held && !await lockScratchName(client, name)) return;
            await client.query(`DROP DATABASE IF EXISTS ${quoteName(name)}`);
        } finally {
            if (client !== holder) await client.end();
        }
        out(chalk.gray(`  ✓ Removed validation database "${name}"`));
    } catch (err) {
        // Not fatal, and not silent: the push has already succeeded, so the
        // worst case is one database left where `prune` can find it.
        outWarn(chalk.gray(
            `  ⚠  Could not remove the Atlas scratch database: ${err instanceof Error ? err.message : String(err)}\n` +
            "     `cora db branch prune --include-dev-diff` clears them."
        ));
    } finally {
        await holder?.end().catch(() => undefined);
    }
}

/**
 * The generated SQL for the project's `search` blocks, if it has any.
 *
 * @param sqlDir directory holding the generated SQL. Defaults to
 *        `.corabase/sql` under the working directory.
 */
export function readSearchDdl(sqlDir: string = generatedSqlDir()): string {
    const searchFile = path.join(sqlDir, "search.sql");
    if (!fs.existsSync(searchFile)) return "";
    return fs.readFileSync(searchFile, "utf-8").trim();
}

/**
 * `search.sql` as the transactions it is applied in: the columns, then each
 * index. Adding a column to a table already there rewrites it and shuts out its
 * readers, and one transaction for all kept them out for as long again, while
 * the index was built.
 */
export function searchDdlSteps(sql: string): string[] {
    const isIndex = (line: string): boolean => /^CREATE INDEX IF NOT EXISTS .*;$/.test(line);
    const lines = sql.split("\n");
    return [lines.filter(line => !isIndex(line)).join("\n"), ...lines.filter(isIndex)];
}

/**
 * Bring the search column, its index and their helpers up to date.
 *
 * Runs *after* Atlas, not before: the statements are `ALTER TABLE ... ADD
 * COLUMN`, so the table has to exist. Atlas is told to ignore these objects
 * entirely (`getSearchExcludes`) — it cannot manage them, and left to itself it
 * would plan a `DROP COLUMN` for every one, since they are absent from the
 * desired state it was given.
 *
 * A no-op when no collection declared `search`. A failure is *not* swallowed:
 * silently pushing a schema whose search column never appeared is how a
 * collection ends up with search configured, no error anywhere, and no results.
 */
export async function applySearchDdl(
    databaseUrl: string,
    sqlDir: string = generatedSqlDir()
): Promise<void> {
    const sql = readSearchDdl(sqlDir);
    if (!sql) return;

    await withAppClient(databaseUrl, async client => {
        for (const step of searchDdlSteps(sql)) await client.query(step);
    });
    out(chalk.gray("  ✓ Applied full-text search columns and indexes"));
}

/** The search columns whose block was edited since they were built: see `changedSearchColumns`. */
export async function readChangedSearchColumns(databaseUrl: string, schemaDir: string): Promise<ChangedSearchColumn[]> {
    const { changedSearchColumns } = await import("./schema/search-column");
    const { planSchema } = await import("./schema/plan/plan-schema");
    const specs = planSchema(await tablesIn(schemaDir)).tables.flatMap(table => table.search ?? []);
    if (specs.length === 0) return [];
    return withAppClient(databaseUrl, client => changedSearchColumns(async text => (await client.query(text)).rows, specs));
}

/** The search columns and indexes the push adds to a table already there: see `missingSearchColumns`. */
export async function readMissingSearch(databaseUrl: string, schemaDir: string): Promise<{
    columns: { table: string; column: string }[];
    indexes: { table: string; index: string; sql: string }[];
}> {
    const { missingSearchColumns, missingSearchIndexes } = await import("./schema/search-column");
    const { planSchema } = await import("./schema/plan/plan-schema");
    const specs = planSchema(await tablesIn(schemaDir)).tables.flatMap(table => table.search ?? []);
    if (specs.length === 0) return { columns: [], indexes: [] };
    return withAppClient(databaseUrl, async client => {
        const query = async (text: string) => (await client.query(text)).rows;
        return { columns: await missingSearchColumns(query, specs), indexes: await missingSearchIndexes(query, specs) };
    });
}

/** Which large tables the plan keeps others waiting for: see `push-lock-notes.ts`. */
export async function readPushLockNotes(
    databaseUrl: string,
    planStatements: readonly string[],
    searchColumns: readonly { table: string; column: string }[]
): Promise<string[]> {
    const { lockNotes, slowPushSteps } = await import("./schema/push-lock-notes");
    const steps = slowPushSteps(planStatements, searchColumns);
    if (steps.length === 0) return [];
    return withAppClient(databaseUrl, client => lockNotes(async text => (await client.query(text)).rows, steps));
}

/**
 * Glob patterns keeping Atlas away from the search objects.
 *
 * Returns an empty list — and so changes nothing — for a project with no
 * `search` block, which is every project that has not opted in.
 */
export async function getSearchExcludes(schemaDir: string): Promise<string[]> {
    const { searchExcludePatterns } = await import("./schema/generate-postgres-ddl-logic");
    return searchExcludePatterns(await tablesIn(schemaDir));
}

/**
 * Every `generated column → column it reads` edge in the database.
 *
 * Read from `pg_depend` rather than by matching names in the expression text:
 * a generated column's `pg_attrdef` row carries one `deptype = 'n'` dependency
 * per column its expression references, which is the catalogue's own answer and
 * cannot be fooled by a column name that also appears inside a string literal
 * or as part of a longer identifier.
 *
 * Used by `db push` to find what has to come out of the way before Atlas runs —
 * see `generated-column-conflicts.ts` for why that is necessary at all.
 */
export async function queryGeneratedColumnDependencies(
    databaseUrl: string
): Promise<GeneratedColumnDependency[]> {
    return withAppClient(databaseUrl, async client => {
        const res = await client.query(`
            SELECT n.nspname       AS "schema",
                   c.relname       AS "table",
                   gen.attname     AS "column",
                   dep.attname     AS "dependsOn"
            FROM pg_attrdef ad
            JOIN pg_class c         ON c.oid = ad.adrelid
            JOIN pg_namespace n     ON n.oid = c.relnamespace
            JOIN pg_attribute gen   ON gen.attrelid = ad.adrelid AND gen.attnum = ad.adnum
            JOIN pg_depend d        ON d.classid = 'pg_attrdef'::regclass
                                   AND d.objid = ad.oid
                                   AND d.refclassid = 'pg_class'::regclass
                                   AND d.refobjid = ad.adrelid
                                   AND d.deptype = 'n'
            JOIN pg_attribute dep   ON dep.attrelid = ad.adrelid AND dep.attnum = d.refobjsubid
            WHERE gen.attgenerated <> ''
              AND NOT gen.attisdropped
              AND NOT dep.attisdropped;
        `);
        return res.rows as GeneratedColumnDependency[];
    });
}

/** What the schema in `schemaDir` tells {@link applyPlannedChanges} and {@link readColumnDependents}. */
async function pushTransactionContext(schemaDir: string): Promise<PushTransactionContext> {
    const { generatePostgresPoliciesDdl, planTablePolicies } = await import("./schema/generate-postgres-ddl-logic");
    const { parseExpectedPolicies } = await import("./security/policy-drift");
    const { loadTables } = await import("./schema/load-tables");
    const tables = await loadTables(schemaDir);
    return {
        declared: parseExpectedPolicies(generatePostgresPoliciesDdl(tables)),
        protectedTables: planTablePolicies(tables),
        viewsSql: readViewsDdl()
    };
}

/** The policies and views that read a column `plan` drops or retypes. */
export async function readColumnDependents(databaseUrl: string, schemaDir: string, plan: string): Promise<ColumnDependent[]> {
    const { dependentsQuery } = await import("./schema/column-dependents-sql");
    const query = dependentsQuery(plan, (await pushTransactionContext(schemaDir)).declared);
    if (!query) return [];
    return withAppClient(databaseUrl, async client => (await client.query(query)).rows as ColumnDependent[]);
}

/**
 * Apply a plan with what has to commit beside it, in one transaction: see
 * `schema/push-transaction.ts`. A failure rolls all of it back but the enum
 * labels, which `labelled` is told of.
 */
export async function applyPlannedChanges(databaseUrl: string, schemaDir: string, plan: string, labelled?: (statement: string) => void): Promise<number> {
    const { runPushTransaction } = await import("./schema/push-transaction");
    const context = await pushTransactionContext(schemaDir);
    return withAppClient(databaseUrl, async client => (await runPushTransaction(client, plan, context, labelled)).statements);
}

/**
 * Apply `backend/sql/*.sql` (see `schema/sql-files.ts`) through the shared
 * applier (`schema/sql-files-apply.ts`), which a provisioning boot runs too:
 * each new or changed file in its own transaction, under the advisory lock a
 * deploying instance takes, recorded in `cora.sql_files`. A failure rolls
 * back that file alone and is rethrown naming it. With `dryRun`, nothing is
 * written and the plan is only returned (an absent ledger reads as empty).
 *
 * On a database moved to `cora`, a file that retypes or drops a moved table's
 * column meets that table's compatibility view, so the files run inside the
 * same lift as the table DDL — as a boot runs them — and only when a file is
 * to run: a push with nothing to apply leaves the views be.
 */
export async function applySqlFiles(databaseUrl: string, dir: string, options: { dryRun?: boolean } = {}): Promise<SqlFilesPlan> {
    const files = readSqlFiles(dir);
    const warn = (message: string) => console.warn(chalk.yellow(`  ⚠  ${message}`));
    const run = (dryRun: boolean, say: (message: string) => void = warn) =>
        withAppClient(databaseUrl, client => applySqlFilesOn(pgClientSqlFilesSession(client), files, { dryRun, warn: say }));
    if (options.dryRun) return run(true);
    // The look ahead is silent: the run after it says whatever there is to say.
    if ((await run(true, () => undefined)).apply.length === 0) return run(false);
    return withCompatViewsLiftedAt(databaseUrl, () => run(false));
}

/**
 * Every column in the database with its current type, for the destructive
 * gate to tell a widening `ALTER COLUMN … TYPE` from one that loses data.
 */
export async function queryColumnTypes(databaseUrl: string): Promise<ExistingColumnType[]> {
    return withAppClient(databaseUrl, async client => (await client.query<ExistingColumnType>(COLUMN_TYPES_SQL)).rows);
}

/** What `plan` takes off a column or a table without losing a row, in words. */
export async function readPlanRemovals(databaseUrl: string, plan: string): Promise<string[]> {
    const { COLUMN_SETTINGS_SQL, describePlanRemovals } = await import("./schema/plan-removals");
    const live = await withAppClient(databaseUrl, async client => (await client.query(COLUMN_SETTINGS_SQL)).rows as LiveColumnSetting[]);
    return describePlanRemovals(plan, live);
}

/**
 * Drop the generated columns standing in the way of an apply.
 *
 * Their indexes and their `COMMENT ON COLUMN` stamp go with them, which is
 * exactly right: `applySearchDdl` rebuilds all three from `search.sql` and a
 * surviving stamp would make the rebuilt column look like drift.
 */
export async function dropGeneratedColumns(
    databaseUrl: string,
    statements: string[]
): Promise<void> {
    if (statements.length === 0) return;
    await withAppClient(databaseUrl, async client => {
        for (const statement of statements) {
            await client.query(statement);
        }
    });
}

/**
 * The generated SQL for the project's `vector` properties, if it has any.
 *
 * @param sqlDir directory holding the generated SQL. Defaults to
 *        `.corabase/sql` under the working directory.
 */
export function readVectorDdl(sqlDir: string = generatedSqlDir()): string {
    const vectorFile = path.join(sqlDir, "vector.sql");
    if (!fs.existsSync(vectorFile)) return "";
    return fs.readFileSync(vectorFile, "utf-8").trim();
}

/**
 * Install pgvector and bring the vector columns and their ANN indexes up to
 * date.
 *
 * Runs *after* Atlas, like {@link applySearchDdl} and for the same reason: the
 * statements are `ALTER TABLE … ADD COLUMN`, so the table has to exist. Atlas
 * is told to ignore these objects entirely ({@link getVectorExcludes}) — it
 * cannot manage a type its dev database is structurally incapable of having,
 * and left to itself it would plan a `DROP COLUMN` for every one.
 *
 * A no-op when no collection declares a `vector` property. A failure is *not*
 * swallowed: a push that reported success while the embedding column never
 * appeared is how a project ends up with vector search configured, no error
 * anywhere, and no results.
 */
export async function applyVectorDdl(
    databaseUrl: string,
    sqlDir: string = generatedSqlDir()
): Promise<void> {
    const sql = readVectorDdl(sqlDir);
    if (!sql) return;

    const { vectorExtensionHint } = await import("./schema/vector-index");
    try {
        await withAppClient(databaseUrl, client => client.query(sql));
    } catch (err) {
        // The boot ensure explains this failure and the push has to as well —
        // it is the same missing extension, and a push is the *more* likely
        // place to meet it. Without this the developer gets a bare
        // `type "vector" does not exist`, which names nothing they can act on
        // and reads like a broken database rather than a line of config.
        const message = err instanceof Error ? err.message : String(err);
        const hint = vectorExtensionHint(message);
        if (!hint) throw err;
        throw new Error(`${message}${hint}`, { cause: err });
    }
    out(chalk.gray("  ✓ Applied vector columns and ANN indexes"));
}

/**
 * Glob patterns keeping Atlas away from the vector objects.
 *
 * Returns an empty list — and so changes nothing — for a project with no
 * `vector` property, which is every project that has not opted in.
 */
export async function getVectorExcludes(schemaDir: string): Promise<string[]> {
    const { vectorExcludePatterns } = await import("./schema/generate-postgres-ddl-logic");
    return vectorExcludePatterns(await tablesIn(schemaDir));
}

/**
 * The generated SQL for the project's `autoValue: "on_update"` properties, if
 * it has any.
 *
 * @param sqlDir directory holding the generated SQL. Defaults to
 *        `.corabase/sql` under the working directory.
 */
export function readTriggersDdl(sqlDir: string = generatedSqlDir()): string {
    const triggersFile = path.join(sqlDir, "triggers.sql");
    if (!fs.existsSync(triggersFile)) return "";
    return fs.readFileSync(triggersFile, "utf-8").trim();
}

/**
 * Install the `updated_at` trigger function and bind it to every column that
 * asked for one.
 *
 * Runs *after* Atlas, like {@link applySearchDdl} and {@link applyVectorDdl}:
 * a trigger needs its table and its column to exist. Atlas is told to ignore
 * the triggers ({@link getTriggerExcludes}) because it cannot manage a function
 * at all — its free tier refuses to parse a desired state containing one.
 *
 * A no-op when no property declares `autoValue: "on_update"`. A failure is
 * *not* swallowed: a push that reported success while the trigger never
 * appeared is how `updated_at` ends up silently stale for every writer that is
 * not the driver, which is the whole reason the trigger exists.
 */
export async function applyTriggersDdl(
    databaseUrl: string,
    sqlDir: string = generatedSqlDir()
): Promise<void> {
    const sql = readTriggersDdl(sqlDir);
    if (!sql) return;

    await withAppClient(databaseUrl, client => client.query(sql));
    out(chalk.gray("  ✓ Applied `updated_at` triggers"));
}

/** The generated SQL for the collections' views, if any declares one. */
export function readViewsDdl(sqlDir: string = generatedSqlDir()): string {
    const viewsFile = path.join(sqlDir, "views.sql");
    if (!fs.existsSync(viewsFile)) return "";
    return fs.readFileSync(viewsFile, "utf-8").trim();
}

/**
 * Create, or recreate where its query changed, every collection's view.
 *
 * Runs *after* Atlas and the triggers: a view reads tables, and Atlas manages
 * no views on its free tier. A failure is not swallowed — a push that reported
 * success while a view was missing would serve every read of it a 500.
 */
export async function applyViewsDdl(
    databaseUrl: string,
    sqlDir: string = generatedSqlDir()
): Promise<void> {
    const sql = readViewsDdl(sqlDir);
    if (!sql) return;

    await withAppClient(databaseUrl, client => client.query(sql)).catch(async (err: unknown) => {
        // Read here, not at the top: it loads the server package, which every
        // command would then wait for at its start.
        const { viewFailure } = await import("./schema/view-failure");
        throw viewFailure(err);
    });
    out(chalk.gray("  ✓ Applied views"));
}

/** @see getSearchExcludes */
export async function getTriggerExcludes(schemaDir: string): Promise<string[]> {
    const { triggerExcludePatterns } = await import("./schema/generate-postgres-ddl-logic");
    return triggerExcludePatterns(await tablesIn(schemaDir));
}

/** The declared CHECKs the migrations already carry unchanged. @see migratedCheckPatterns */
export async function getMigratedCheckPatterns(schemaDir: string, migrations: string): Promise<string[]> {
    const { migratedCheckPatterns } = await import("./schema/plan/check-constraints");
    return migratedCheckPatterns(await tablesIn(schemaDir), migrations);
}

/**
 * Query the live database for every user table/view outside the system
 * catalogs. Separated from {@link getTableExcludes} so its failure mode can
 * be handled explicitly (fail closed) and so tests can inject a stub.
 */
/** An index as the catalogue names it: its schema, its table and its own name. */
export interface ExistingIndex {
    schema: string;
    table: string;
    index: string;
}

/**
 * Every index Postgres holds on a table, by its parts — never joined with `.`,
 * which a name may itself contain.
 *
 * Constraint-backed indexes are left out: a `PRIMARY KEY` or a `UNIQUE` is a
 * *constraint* to Atlas, diffed from the constraint declaration, and naming its
 * index in an exclude would shield the constraint itself.
 */
export async function queryExistingIndexes(databaseUrl: string): Promise<ExistingIndex[]> {
    return withAppClient(databaseUrl, async client => {
        const res = await client.query<ExistingIndex>(`
            SELECT n.nspname AS "schema", t.relname AS "table", i.relname AS "index"
            FROM pg_index x
            JOIN pg_class i ON i.oid = x.indexrelid
            JOIN pg_class t ON t.oid = x.indrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND t.relkind IN ('r', 'p')
              AND NOT EXISTS (
                  SELECT 1 FROM pg_constraint c WHERE c.conindid = i.oid
              );
        `);
        return res.rows;
    });
}

/**
 * Glob patterns keeping Atlas away from indexes that are not Corabase's.
 *
 * The problem this solves is live and predates the `indexes:` block. `db push`
 * is declarative, so an index on a managed table that is absent from
 * `schema.sql` is drift — and Atlas plans `DROP INDEX` for it. Verified
 * against atlas v1.2.3: create one by hand, re-run an unchanged push, and the
 * plan is a bare drop. `DROP INDEX` is not in `DESTRUCTIVE_PATTERNS`, so the
 * auto-approved apply took it without asking. Until now the only way to have
 * an index at all was to write it by hand, which made that the *only* outcome.
 *
 * Ownership rather than a prompt, because once indexes are declarable a drop
 * is usually correct: removing one from the config should remove it from the
 * database, quietly. What must never be dropped is an index Corabase never
 * created — a hand-written one, or one an introspected database arrived with.
 * {@link isCorabaseIndexName} is the test, the same arrangement
 * `isGeneratedPolicyName` uses to let policy reconciliation drop only what it
 * generated.
 *
 * The named-in-the-desired-state check comes first and is what makes removal
 * work: a declared index that the author has just deleted still matches the
 * name pattern, is no longer in the plan, and so is *not* excluded — Atlas
 * drops it, as intended.
 *
 * Three-part `schema.table.index`, never two: a two-part pattern reads as a
 * *table* named `<index>` in a *schema* named `<table>`, matches nothing, and
 * reports no error — the trap already recorded for the search excludes. And
 * spelled by `atlasExcludePattern`: a raw `orders_idx[v1]` is a glob that
 * matches `orders_idxv`, so that index was dropped with no prompt.
 */
export async function getForeignIndexExcludes(
    databaseUrl: string,
    schemaDir: string,
    deps: {
        queryExistingIndexes?: (databaseUrl: string) => Promise<ExistingIndex[]>;
        getManagedIndexNames?: (schemaDir: string) => Promise<Set<string>>;
    } = {}
): Promise<string[]> {
    const queryIndexes = deps.queryExistingIndexes ?? queryExistingIndexes;
    const getManaged = deps.getManagedIndexNames ?? managedIndexNames;

    const managed = await getManaged(schemaDir);

    let existing: ExistingIndex[];
    try {
        existing = await queryIndexes(databaseUrl);
    } catch (err) {
        // Fails CLOSED, like getTableExcludes: without the catalogue we cannot
        // tell a foreign index from one of ours, and guessing wrong destroys
        // an index somebody is relying on.
        throw new ExcludeIntrospectionError(
            `Failed to introspect the database for unmanaged indexes: ${err instanceof Error ? err.message : String(err)}`,
            err
        );
    }

    return existing
        .filter(({ index }) => {
            if (managed.has(index)) return false;   // ours, and still declared
            return !isCorabaseIndexName(index);       // ours, but no longer declared -> let it drop
        })
        .map(({ schema, table, index }) => atlasExcludePattern(schema, table, index));
}

/**
 * The index names the current tables would create — search, vector and
 * declared alike. Anything Atlas would emit is by definition not foreign.
 */
async function managedIndexNames(schemaDir: string): Promise<Set<string>> {
    const tables = await tablesIn(schemaDir);
    const { searchExcludePatterns, vectorExcludePatterns } =
        await import("./schema/generate-postgres-ddl-logic");
    const { buildTableIndexSpecs } = await import("./schema/table-index");

    const names = new Set<string>(
        tables.flatMap(table => buildTableIndexSpecs(table.descriptor)).map(spec => spec.indexName)
    );
    // Search and vector objects are excluded from Atlas wholesale by their own
    // patterns; listing them here too is harmless and keeps this the single
    // answer to "is this index one of ours". The doc comment above claimed
    // vector was here long before it was — so an ANN index answered that
    // question with "somebody else's".
    for (const pattern of [...searchExcludePatterns(tables), ...vectorExcludePatterns(tables)]) {
        const object = excludePatternParts(pattern)?.[2];
        if (object !== undefined) names.add(object);
    }
    return names;
}

/** Every CHECK, EXCLUDE, UNIQUE and foreign key constraint the database holds. @see UNDECLARABLE_CONSTRAINTS_SQL */
export async function queryUndeclarableConstraints(databaseUrl: string): Promise<ExistingConstraint[]> {
    return withAppClient(databaseUrl, async client =>
        (await client.query<ExistingConstraint>(UNDECLARABLE_CONSTRAINTS_SQL)).rows);
}

/**
 * Patterns keeping Atlas away from the CHECK, EXCLUDE and UNIQUE constraints
 * the tables do not declare. See `schema/undeclarable-constraints.ts`.
 *
 * Fails CLOSED, like {@link getTableExcludes}: without the catalogue nothing
 * says which constraints are there, and a partial list lets the push drop a
 * rule the database enforces. `desiredSql` is the `schema.sql` Atlas is about
 * to diff against; a constraint it declares is Atlas's to manage.
 */
export async function getUndeclaredConstraintExcludes(
    databaseUrl: string,
    desiredSql: string,
    deps: { queryConstraints?: (databaseUrl: string) => Promise<ExistingConstraint[]> } = {}
): Promise<string[]> {
    const queryConstraints = deps.queryConstraints ?? queryUndeclarableConstraints;
    let existing: ExistingConstraint[];
    try {
        existing = await queryConstraints(databaseUrl);
    } catch (err) {
        throw new ExcludeIntrospectionError(
            `Failed to introspect the database for constraints: ${err instanceof Error ? err.message : String(err)}`,
            err
        );
    }
    return undeclaredConstraintExcludes(existing, desiredSql);
}

/** Everything a plan could name, and the tables it belongs to: see `schema/plan-scope.ts`. */
export async function queryCatalogueObjects(databaseUrl: string): Promise<CatalogueObject[]> {
    return withAppClient(databaseUrl, async client => (await client.query<CatalogueObject>(CATALOGUE_OBJECTS_SQL)).rows);
}

/** Patterns for the types no declared table uses. Fails closed, like {@link getTableExcludes}. */
export async function getUnusedTypeExcludes(databaseUrl: string, schemaDir: string, desiredSql: string): Promise<string[]> {
    const managed = await getTableIncludes(schemaDir);
    try {
        return unusedTypeExcludes(await queryCatalogueObjects(databaseUrl), managed, desiredSql);
    } catch (err) {
        throw new ExcludeIntrospectionError(`Failed to introspect the database for types: ${err instanceof Error ? err.message : String(err)}`, err);
    }
}

/** The planned `DROP TYPE`s of a type an undeclared table is of too. See `droppedType` in `schema/plan-scope.ts`. */
export async function readTypesInUse(databaseUrl: string, schemaDir: string, statements: readonly string[]): Promise<{ statement: string; type: string; tables: string[] }[]> {
    const { droppedType, TABLES_OF_TYPE_SQL } = await import("./schema/plan-scope");
    const drops = statements.flatMap(statement => {
        const type = droppedType(statement);
        return type === undefined ? [] : [{ statement, type }];
    });
    if (drops.length === 0) return [];
    const declared = await getTableIncludes(schemaDir);
    return withAppClient(databaseUrl, async client => {
        const inUse: { statement: string; type: string; tables: string[] }[] = [];
        for (const drop of drops) {
            const { rows } = await client.query<{ name: string }>(TABLES_OF_TYPE_SQL, [drop.type]);
            const tables = rows.map(row => row.name).filter(name => !declared.includes(name));
            if (tables.length > 0) inUse.push({ ...drop, tables });
        }
        return inUse;
    });
}

/** The vector columns the declared tables lost: see `schema/removed-vectors.ts`. */
export async function readRemovedVectors(databaseUrl: string, schemaDir: string): Promise<RemovedVectors> {
    const { LIVE_VECTOR_COLUMNS_SQL, removedVectors } = await import("./schema/removed-vectors");
    const { planSchema } = await import("./schema/plan/plan-schema");
    const live = await withAppClient(databaseUrl, async client => (await client.query<LiveVectorColumn>(LIVE_VECTOR_COLUMNS_SQL)).rows);
    return live.length === 0 ? { gone: [], retyped: [] } : removedVectors(live, planSchema(await tablesIn(schemaDir)));
}

/** The declared names another kind of object has: see `schema/plan-scope.ts`. */
export async function readTakenNames(databaseUrl: string, schemaDir: string, desiredSql: string): Promise<string[]> {
    return takenNames(await queryCatalogueObjects(databaseUrl), await getTableIncludes(schemaDir), desiredSql);
}

/** {@link sparingColumns} for the declared tables' columns. */
export async function sparingDeclaredColumns(patterns: readonly string[], schemaDir: string): Promise<string[]> {
    if (patterns.length === 0) return [];
    const { planSchema } = await import("./schema/plan/plan-schema");
    return sparingColumns(patterns, planSchema(await tablesIn(schemaDir)).tables.flatMap(({ schema, table, columns }) =>
        columns.map(({ column }) => [schema, table, column] as const)));
}

/** The statements of a plan the push must not run: see `schema/plan-scope.ts`. */
export async function readOutOfScopeStatements(databaseUrl: string, schemaDir: string, statements: readonly string[], desiredSql: string): Promise<string[]> {
    if (statements.length === 0) return [];
    return outOfScopeStatements(statements, await queryCatalogueObjects(databaseUrl), await getTableIncludes(schemaDir), desiredSql);
}

/** A type by schema and name. */
export interface ExistingType {
    schema: string;
    name: string;
}

/** A table or view as the catalogue names it. */
export interface ExistingTable {
    schema: string;
    table: string;
    /**
     * The enum, domain and range types its columns are of (an array column:
     * its element type) — what Atlas would drop from under it were the table
     * excluded and the type not.
     */
    types?: readonly ExistingType[];
    /** Split into partitions, which Atlas has no model of. */
    partitioned?: boolean;
    /** Another table `INHERITS` it, or it another, which Atlas has no model of either. */
    inherits?: boolean;
}

/** Throws when the project declares a view this server cannot create. See `schema/server-version.ts`. */
export async function refuseUnsupportedViews(databaseUrl: string, schemaDir: string): Promise<void> {
    const { planSchema } = await import("./schema/plan/plan-schema");
    const { assertViewsSupported } = await import("./schema/server-version");
    const { views } = planSchema(await tablesIn(schemaDir));
    if (views.length === 0) return;
    await withAppClient(databaseUrl, client => assertViewsSupported({ query: async (text) => ({ rows: (await client.query(text)).rows }) }, views));
}

/** A table a push manages and Atlas cannot: its name as `schema.table`, and what it is. */
export interface TableAtlasLeaves {
    name: string;
    is: "partitioned" | "part of an inheritance";
}

/** The partitioned tables a push manages, and those that inherit or are inherited from. */
export async function readTablesAtlasLeaves(databaseUrl: string, schemaDir: string): Promise<TableAtlasLeaves[]> {
    const declared = await getTableIncludes(schemaDir);
    return (await queryExistingTables(databaseUrl))
        .filter(t => (t.partitioned || t.inherits) && declared.includes(`${t.schema}.${t.table}`))
        .map(t => ({ name: `${t.schema}.${t.table}`, is: t.partitioned ? "partitioned" : "part of an inheritance" }));
}

/**
 * Every table, view, materialized view and foreign table outside Postgres's
 * own schemas, whoever owns it.
 *
 * From `pg_class`, not `information_schema.tables`, which lists only what this
 * role holds a privilege on. Atlas lists every one, so another application's
 * table this login was never granted was missing from the exclude list, and a
 * push planned `DROP TABLE` for it.
 */
export async function queryExistingTables(databaseUrl: string): Promise<ExistingTable[]> {
    return withAppClient(databaseUrl, async client => {
        const res = await client.query<ExistingTable>(`
            SELECT n.nspname AS "schema", c.relname AS "table", COALESCE(used.types, '[]'::json) AS "types",
                   c.relkind = 'p' AS "partitioned",
                   c.relkind = 'r' AND NOT c.relispartition
                       AND EXISTS (SELECT 1 FROM pg_inherits i WHERE c.oid IN (i.inhrelid, i.inhparent)) AS "inherits"
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN LATERAL (
                SELECT json_agg(DISTINCT jsonb_build_object('schema', tn.nspname, 'name', ty.typname)) AS types
                FROM pg_attribute a
                JOIN pg_type col ON col.oid = a.atttypid
                JOIN pg_type ty ON ty.oid = CASE WHEN col.typcategory = 'A' AND col.typelem <> 0 THEN col.typelem ELSE col.oid END
                JOIN pg_namespace tn ON tn.oid = ty.typnamespace
                WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND ty.typtype IN ('e', 'd', 'r')
            ) used ON true
            WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
              AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%';
        `);
        return res.rows;
    });
}

/**
 * Every schema in the database that is not Postgres's own (`pg_*`,
 * `information_schema`) — including the ones that hold no table, which
 * {@link queryExistingTables} cannot see and Atlas still plans to drop.
 */
export async function queryExistingSchemas(databaseUrl: string): Promise<string[]> {
    return withAppClient(databaseUrl, async client => {
        const res = await client.query<{ schema: string }>(`
            SELECT nspname AS "schema"
            FROM pg_namespace
            WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%';
        `);
        return res.rows.map(row => row.schema);
    });
}

/**
 * Raised when the exclude list could not be built. `db push` MUST abort on
 * this rather than continue: the exclude list is the only thing shielding
 * non-collection (user/system) tables from the auto-approved declarative
 * apply. A partial list — the old fail-open behaviour — meant a transient
 * introspection hiccup dropped every table not present in `schema.sql`.
 */
export class ExcludeIntrospectionError extends Error {
    constructor(message: string, readonly cause?: unknown) {
        super(message);
        this.name = "ExcludeIntrospectionError";
    }
}

/**
 * Build the `--exclude` list that protects tables Corabase doesn't manage from
 * the declarative apply. Anything not backing a collection (or its M2M
 * junctions) is excluded so Atlas never drops it.
 *
 * A schema no declared table lives in is excluded whole — the schema object
 * and everything in it — as `rebase` and `auth` are. Excluding only its tables
 * left the schema itself in the diff, and Atlas planned `DROP SCHEMA … CASCADE`
 * for it, which takes the excluded tables with it: another application's
 * `legacy` schema, or a Supabase database's `storage`, `realtime`,
 * `extensions`. The destructive gate then refused every non-interactive push
 * over a change nobody made, and a push confirmed for a column the user did
 * mean to drop dropped the other schema too. Everything the desired state
 * creates lives in a declared table's schema, so nothing it needs is hidden.
 *
 * The same holds one level down: an enum (domain, range) type an excluded
 * table's column is of is excluded too, unless a table Atlas manages uses it.
 * Left in, Atlas planned `DROP TYPE` for another application's enum in
 * `public` — refused by the gate, and failing on the dependency when
 * confirmed, which rolled back the user's real change with it.
 *
 * The framework's own schema, `cora`, is excluded whole only while no declared
 * table lives in it. An app table declared `schema: "cora"` (or `"rebase"`,
 * which reads as `cora` since 0.40) is the app's, and Atlas manages it like
 * any other: a retype, a dropped column, a new index or a changed default on
 * it used to be skipped while the push said "Schema is synced". Everything
 * else there stays out of Atlas's reach, by name — see
 * {@link frameworkSchemaExcludes}.
 *
 * Fails **closed**: if the database can't be introspected we cannot know
 * which tables to protect, so we throw {@link ExcludeIntrospectionError}
 * instead of returning a near-empty list and letting the caller drop
 * everything.
 *
 * `deps` is injectable for tests; production uses the real pg-backed queries.
 */
export async function getTableExcludes(
    databaseUrl: string,
    schemaDir: string,
    deps: {
        queryExistingTables?: (databaseUrl: string) => Promise<ExistingTable[]>;
        queryExistingSchemas?: (databaseUrl: string) => Promise<string[]>;
        getIncludes?: (schemaDir: string) => Promise<string[]>;
        querySchemaObjects?: (databaseUrl: string, schema: string) => Promise<SchemaObjects>;
        getAuthTables?: (schemaDir: string) => Promise<string[]>;
    } = {}
): Promise<string[]> {
    const getIncludes = deps.getIncludes ?? getTableIncludes;
    const queryTables = deps.queryExistingTables ?? queryExistingTables;
    const querySchemas = deps.queryExistingSchemas ?? queryExistingSchemas;
    const queryObjects = deps.querySchemaObjects ?? querySchemaObjects;
    const getAuthTables = deps.getAuthTables ?? authTablesIn;

    const includes = await getIncludes(schemaDir);

    let existingTables: ExistingTable[];
    let existingSchemas: string[];
    try {
        existingTables = await queryTables(databaseUrl);
        existingSchemas = await querySchemas(databaseUrl);
    } catch (err) {
        throw new ExcludeIntrospectionError(
            `Failed to introspect the database for unmapped tables: ${err instanceof Error ? err.message : String(err)}`,
            err
        );
    }

    // A schema is the project's when a declared table (or junction) names it.
    // Read as a prefix, so a schema whose own name holds a dot is never taken
    // for undeclared — the worst a near miss does is keep per-table excludes.
    const declaredSchema = (schema: string): boolean => includes.some(include => include.startsWith(`${schema}.`));

    // `cora` table by table when the app declares a table there — except on a
    // database still on the pre-0.40 `rebase` schema (only ever read so under
    // `--dry-run`: a real push moves it first), where what `cora` will hold is
    // the move's to decide and nothing there is the app's yet.
    const pendingMove = !existingSchemas.includes(CORABASE_SCHEMA) && existingSchemas.includes(LEGACY_CORABASE_SCHEMA);
    const coraByObject = declaredSchema(CORABASE_SCHEMA) && !pendingMove;

    // Schemas the declarative apply must never touch. `rebase` is the 0.40
    // compatibility schema (views and function wrappers over `cora`, and on a
    // database the move has not reached, everything). Excluding both the
    // schema object AND its contents keeps Atlas from planning a
    // `DROP SCHEMA … CASCADE` — which on a live database would take the
    // user/auth tables with it. `cora` is on it while no declared table lives
    // there. `atlas_schema_revisions.*` covers a revision table living outside
    // the `cora` schema — an externally managed Atlas setup — which the apply
    // must not plan changes against either.
    //
    // `auth` stays on this list even though Corabase no longer creates it, and
    // that is the point: on a database still holding the pre-1.0 schema it must
    // survive until the guarded cleanup retires it, and on a Supabase database
    // it is somebody else's and must never be in scope at all. Removing it here
    // would let a `db push` plan `DROP SCHEMA auth CASCADE` against a live
    // Supabase installation.
    const excludes: string[] = [
        "atlas_schema_revisions.*", "auth", "auth.*",
        ...(coraByObject ? [] : [CORABASE_SCHEMA, `${CORABASE_SCHEMA}.*`]),
        LEGACY_CORABASE_SCHEMA, `${LEGACY_CORABASE_SCHEMA}.*`
    ];
    const wholeSchemas = new Set(["auth", LEGACY_CORABASE_SCHEMA, ...(coraByObject ? [] : [CORABASE_SCHEMA])]);

    // `public` holding no declared table, beside a schema that does, is
    // excluded object by object rather than whole. Every database Atlas plans
    // in has a `public` schema, and with it excluded from the target and the
    // scratch database alike, Atlas aborts the plan: "the planned state does
    // not match the desired state" (`CREATE SCHEMA "public"` on one side
    // only; measured on the pinned 1.2.3). So a project whose every table is
    // in `cora`, or in a schema of its own, could not push at all.
    const publicByObject = includes.length > 0 && !declaredSchema("public")
        && existingSchemas.includes("public");
    // Read from the catalogue below, object by object, not from `existingTables`.
    const byObject = new Set([...(coraByObject ? [CORABASE_SCHEMA] : []), ...(publicByObject ? ["public"] : [])]);
    const elsewhere = (schema: string): boolean => !byObject.has(schema);

    for (const schema of new Set([...existingSchemas, ...existingTables.map(t => t.schema)])) {
        if (wholeSchemas.has(schema) || declaredSchema(schema) || byObject.has(schema)) continue;
        wholeSchemas.add(schema);
        excludes.push(atlasExcludePattern(schema), `${atlasExcludePattern(schema)}.*`);
    }

    // A declared table that is partitioned too: Atlas's free tier reads it as a
    // plain one and stops the whole push on it ("cannot make a partitioned
    // table non-partitioned"). One that inherits reads as two tables with a
    // column each, one sequence between them. The push says it is left alone.
    const excluded = (t: ExistingTable): boolean => wholeSchemas.has(t.schema) || t.partitioned === true || t.inherits === true || !includes.includes(`${t.schema}.${t.table}`);
    for (const t of existingTables) {
        if (!wholeSchemas.has(t.schema) && elsewhere(t.schema) && excluded(t)) excludes.push(atlasExcludePattern(t.schema, t.table));
    }

    const typeKey = (type: ExistingType): string => JSON.stringify([type.schema, type.name]);
    const managedTypes = new Set(existingTables.filter(t => !excluded(t)).flatMap(t => (t.types ?? []).map(typeKey)));
    const excludedTypes = new Set<string>();
    for (const type of existingTables.filter(excluded).flatMap(t => t.types ?? [])) {
        const key = typeKey(type);
        if (wholeSchemas.has(type.schema) || !elsewhere(type.schema) || managedTypes.has(key) || excludedTypes.has(key)) continue;
        excludedTypes.add(key);
        excludes.push(atlasExcludePattern(type.schema, type.name));
    }

    const objectsIn = async (schema: string): Promise<SchemaObjects> => {
        try {
            return await queryObjects(databaseUrl, schema);
        } catch (err) {
            throw new ExcludeIntrospectionError(
                `Failed to introspect the "${schema}" schema: ${err instanceof Error ? err.message : String(err)}`,
                err
            );
        }
    };

    if (publicByObject) {
        // Nothing in it is declared: every relation and every type, by name.
        const objects = await objectsIn("public");
        for (const name of new Set([...objects.relations, ...objects.types.map(type => type.name)])) {
            excludes.push(atlasExcludePattern("public", name));
        }
    }

    if (coraByObject) {
        const objects = await objectsIn(CORABASE_SCHEMA);
        let authTables: string[];
        try {
            authTables = await getAuthTables(schemaDir);
        } catch (err) {
            throw new ExcludeIntrospectionError(
                `Failed to read the project's auth table: ${err instanceof Error ? err.message : String(err)}`,
                err
            );
        }
        excludes.push(...frameworkSchemaExcludes(includes, objects, authTables));
    }

    return excludes;
}

/** What a schema holds that Atlas could see: its relations and its standalone types. */
export interface SchemaObjects {
    /** Every table, view, materialized view and foreign table, by name. */
    relations: readonly string[];
    /** Every enum, domain, range and standalone composite type, with the tables whose columns are of it (as `schema.table`). */
    types: readonly { name: string; usedBy: readonly string[] }[];
}

/**
 * The excludes that keep Atlas off everything in `cora` but the app's own
 * declared tables, once the app declares one there.
 *
 * - The framework's tables by name, whether or not they exist yet: the
 *   internal tables and the auth users table ({@link withheldTablesIn}), and
 *   the project's `defineAuthTable` when it lives in `cora`. Always, even when
 *   a declared table shares the name: the users table is one, and the
 *   framework provisions its columns — Atlas planning against the declaration
 *   would drop or retype them. On a fresh database the desired state's
 *   `cora.users` would otherwise be created by Atlas ahead of auth.
 * - Every other relation in `cora` no declared table backs: a framework table
 *   off that list (storage, webhooks, a newer release's), a view.
 * - Every type there no managed table's column is of: a framework enum, one
 *   nothing uses any more. An app enum on a declared table stays Atlas's.
 *
 * Functions, triggers, sequences and views are not Atlas's to see at all on
 * its free tier (it does not inspect them; measured on the pinned 1.2.3), and
 * the compatibility schema `rebase` is excluded whole.
 */
export function frameworkSchemaExcludes(
    includes: readonly string[],
    objects: SchemaObjects,
    authTables: readonly string[]
): string[] {
    const framework = new Set([
        ...withheldTablesIn(CORABASE_SCHEMA),
        ...authTables.filter(name => name.startsWith(`${CORABASE_SCHEMA}.`)).map(name => name.slice(CORABASE_SCHEMA.length + 1))
    ]);
    const managed = (qualified: string): boolean =>
        includes.includes(qualified)
        && !(qualified.startsWith(`${CORABASE_SCHEMA}.`) && framework.has(qualified.slice(CORABASE_SCHEMA.length + 1)));
    const excluded = new Set(framework);
    for (const relation of objects.relations) {
        if (!managed(`${CORABASE_SCHEMA}.${relation}`)) excluded.add(relation);
    }
    for (const type of objects.types) {
        if (!type.usedBy.some(managed)) excluded.add(type.name);
    }
    return [...excluded].map(name => atlasExcludePattern(CORABASE_SCHEMA, name));
}

/**
 * The relations and standalone types in `schema`, read from `pg_class` and
 * `pg_type` — not `information_schema`, which shows only what this role holds
 * a privilege on, while Atlas sees (and plans against) the rest.
 */
export async function querySchemaObjects(databaseUrl: string, schema: string): Promise<SchemaObjects> {
    return withAppClient(databaseUrl, async client => {
        const relations = await client.query<{ name: string }>(`
            SELECT c.relname AS name
            FROM pg_class c
            WHERE c.relnamespace = to_regnamespace($1) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        `, [schema]);
        const types = await client.query<{ name: string; usedBy: string[] }>(`
            SELECT t.typname AS name,
                   COALESCE((
                       SELECT array_agg(DISTINCT n.nspname || '.' || c.relname)
                       FROM pg_attribute a
                       JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p')
                       JOIN pg_namespace n ON n.oid = c.relnamespace
                       JOIN pg_type col ON col.oid = a.atttypid
                       WHERE a.attnum > 0 AND NOT a.attisdropped
                         AND (col.oid = t.oid OR (col.typcategory = 'A' AND col.typelem = t.oid))
                   ), ARRAY[]::text[]) AS "usedBy"
            FROM pg_type t
            LEFT JOIN pg_class r ON r.oid = t.typrelid
            WHERE t.typnamespace = to_regnamespace($1)
              AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND r.relkind = 'c'))
        `, [schema]);
        return {
            relations: relations.rows.map(row => row.name),
            types: types.rows
        };
    });
}

/**
 * The note `db push` prints for the auth users table when the app declares a
 * change there that the push does not apply — see `schema/push-auth-table-note.ts`.
 * Empty when nothing is pending, and when the table cannot be read: a note is
 * not worth failing a push over.
 */
export async function readAuthTableNotes(databaseUrl: string, schemaDir: string): Promise<string[]> {
    const { planSchema } = await import("./schema/plan/plan-schema");
    const { authTableNotes } = await import("./schema/push-auth-table-note");
    try {
        const tables = await tablesIn(schemaDir);
        const auth = tables.find(table => table.descriptor.auth !== undefined)?.descriptor;
        if (!auth || auth.schema !== CORABASE_SCHEMA) return [];
        const planned = planSchema(tables).tables.find(table => table.schema === auth.schema && table.table === auth.table);
        if (!planned) return [];
        const live = await withAppClient(databaseUrl, async client => (await client.query<{ column: string; type: string }>(`
            SELECT a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
            FROM pg_attribute a
            WHERE a.attrelid = to_regclass(format('%I.%I', $1::text, $2::text)) AND a.attnum > 0 AND NOT a.attisdropped
        `, [auth.schema, auth.table])).rows);
        return authTableNotes(planned, live);
    } catch {
        return [];
    }
}

/** What Atlas's scratch database has to be given to plan from `sql`: see `schema/scratch-types.ts`. */
export async function readScratchTypes(databaseUrl: string, sql: string): Promise<ScratchType[]> {
    const { LIVE_EXPRESSIONS_SQL, SCRATCH_TYPES_SQL, neededScratchTypes } = await import("./schema/scratch-types");
    return withAppClient(databaseUrl, async client => {
        const path = await client.query<{ schemas: string[] }>("SELECT current_schemas(false)::text[] AS schemas");
        await client.query("BEGIN");
        try {
            await client.query("SET LOCAL search_path TO ''");
            const { rows } = await client.query<Omit<ScratchType, "names" | "usedBy"> & { names: string[] | null; usedBy: string[] | null }>(
                SCRATCH_TYPES_SQL, [path.rows[0]?.schemas ?? []]
            );
            const live = await client.query<{ table: string; sql: string }>(LIVE_EXPRESSIONS_SQL);
            return neededScratchTypes(rows.map(row => ({ ...row, names: row.names ?? [], usedBy: row.usedBy ?? [] })), sql, live.rows);
        } finally {
            await client.query("ROLLBACK");
        }
    });
}

/**
 * Give the scratch database `types`, and say which it cannot have. On a
 * connection of its own, closed again: Atlas needs the database to itself.
 */
export async function giveScratchTypes(devDatabaseUrl: string, types: readonly ScratchType[], everyEnum: boolean): Promise<{ given: ScratchType[]; refused: RefusedScratchType[] }> {
    const { scratchTypesSetupSql } = await import("./schema/scratch-types");
    const { Client } = await import("pg");
    const client = new Client({ connectionString: devDatabaseUrl });
    client.on("error", () => undefined);
    const label = (type: ScratchType): string => `${type.kind} ${type.name}`;
    const reasonOf = (err: unknown): string => err instanceof Error ? err.message : String(err);
    const given: ScratchType[] = [];
    const refused: RefusedScratchType[] = [];
    try {
        await client.connect();
        // Tried once and undone, for the reason: from inside the trigger it
        // would reach nobody.
        await client.query("BEGIN");
        for (const type of types) {
            await client.query("SAVEPOINT one");
            try {
                await client.query(`CREATE SCHEMA IF NOT EXISTS "${type.schema.replace(/"/g, "\"\"")}"`);
                const there = await client.query<{ there: boolean }>(`SELECT ${type.present} AS there`);
                if (!there.rows[0]?.there) await client.query(type.create);
                given.push(type);
            } catch (err) {
                refused.push({ label: label(type), reason: reasonOf(err) });
                await client.query("ROLLBACK TO SAVEPOINT one");
            }
        }
        await client.query("ROLLBACK");
        if (given.length > 0) await client.query(scratchTypesSetupSql(given, everyEnum));
        return { given, refused };
    } catch (err) {
        return { given: [], refused: types.map(type => ({ label: label(type), reason: reasonOf(err) })) };
    } finally {
        await client.end().catch(() => undefined);
    }
}

/** Undo {@link giveScratchTypes}. A scratch database that is gone or refuses has nothing left to undo that matters. */
export async function takeScratchTypesBack(devDatabaseUrl: string): Promise<void> {
    const { SCRATCH_TYPES_TEARDOWN_SQL } = await import("./schema/scratch-types");
    const { Client } = await import("pg");
    const client = new Client({ connectionString: devDatabaseUrl });
    client.on("error", () => undefined);
    try {
        await client.connect();
        await client.query(SCRATCH_TYPES_TEARDOWN_SQL);
    } catch {
        // Left behind, it is replaced by the next run.
    } finally {
        await client.end().catch(() => undefined);
    }
}

/** The tables declared with `defineAuthTable`, as `schema.table`. */
export async function authTablesIn(schemaDir: string): Promise<string[]> {
    return (await tablesIn(schemaDir))
        .map(table => table.descriptor)
        .filter(descriptor => descriptor.auth !== undefined)
        .map(descriptor => `${descriptor.schema}.${descriptor.table}`);
}
