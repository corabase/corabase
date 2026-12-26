/**
 * Backup / restore orchestration: thin, well-typed wrappers around
 * `pg_dump` and `pg_restore`, plus binary detection, version pre-flight,
 * and upload/prune against a storage backend.
 *
 * The pure argument- and policy-logic lives in `pg-tools.ts` and
 * `retention.ts`; this module is the impure edge (spawns processes, talks
 * to Postgres and storage) and is intentionally kept small.
 */
import { randomBytes } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { execa as Execa } from "execa";
import type { StorageController } from "@corabase/server";
import { pgToolVariable, resolvePgBinary } from "./pg-binary";
import {
    BackupDestination,
    buildBackupFilename,
    buildPgDumpArgs,
    buildPgDumpallGlobalsArgs,
    buildRowSecurityPgOptions,
    diagnoseRowSecurityDumpFailure,
    type RowSecurityIdentity,
    buildPgRestoreArgs,
    buildPgRestoreListArgs,
    buildPgRestoreScriptArgs,
    buildPsqlScriptArgs,
    cleanRestorePrelude,
    checkToolServerCompatibility,
    connectionCanName,
    type DumpObjects,
    globalsFileForDump,
    joinStorageKey,
    parsePgToolMajor,
    parseBackupTimestamp,
    parseDumpObjects,
    quoteIdentifier,
    serverVersionNumToMajor,
    VersionCompatibility
} from "./pg-tools";
import { BackupObject, RetentionOptions, selectBackupsToPrune } from "./retention";
import { applyGlobalsWith, discardPartialDumpWith, pruneWith } from "./backup-logic";
import { splitPassword } from "../utils/connection-string";

/**
 * execa, loaded when a backup first runs a tool rather than when the driver is
 * imported.
 *
 * Every runtime imports this module, because the driver's index re-exports the
 * backup API, and most runtimes never take a backup. execa and its
 * dependencies are about 200 KB of source that V8 holds for the life of the
 * process once loaded, plus the `child_process`, `tty` and `v8` built-ins they
 * import. A static import here also kept the CLI's small flag-parsing helpers
 * in the same chunk, so every boot loaded all of it.
 */
function loadExeca(): Promise<typeof Execa> {
    return import("execa").then(module => module.execa);
}

/**
 * How a libpq tool is invoked for a connection string: the URL its command
 * line carries, and the environment it runs in.
 *
 * The password goes in `PGPASSWORD`, never on the command line, where every
 * process listing could read it and every failure printed it back (execa's
 * error repeats the command). See {@link splitPassword}.
 */
function libpqInvocation(
    connectionString: string,
    env: Record<string, string | undefined>
): { connectionString: string; env: Record<string, string> } {
    const split = splitPassword(connectionString);
    const toolEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) toolEnv[key] = value;
    }
    if (split.password !== null) toolEnv.PGPASSWORD = split.password;
    return { connectionString: split.connectionString, env: toolEnv };
}

/**
 * Remove a dump artifact abandoned by a failed tool run. See
 * {@link discardPartialDumpWith} for why this exists and why the logic lives
 * in the execa-free module.
 */
export function discardPartialDump(file: string): void {
    discardPartialDumpWith(
        (f) => fs.existsSync(f),
        (f) => fs.unlinkSync(f),
        file
    );
}

export class BackupToolError extends Error {
    constructor(message: string, readonly hint?: string) {
        super(message);
        this.name = "BackupToolError";
    }
}

export { resolvePgBinary };

/** Run `<bin> --version` and extract the major version. */
export async function detectToolMajor(bin: string): Promise<number | null> {
    const execa = await loadExeca();
    try {
        const { stdout } = await execa(bin, ["--version"]);
        return parsePgToolMajor(stdout);
    } catch {
        return null;
    }
}

/** Query the server for its major version via `server_version_num`. */
export async function getServerVersionMajor(connectionString: string): Promise<number | null> {
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    client.on("error", () => undefined);
    await client.connect();
    try {
        const res = await client.query("SHOW server_version_num");
        const raw = res.rows?.[0]?.server_version_num;
        return serverVersionNumToMajor(raw);
    } finally {
        await client.end();
    }
}

/** PGlite names itself in `version()`: `PostgreSQL 18.3 (PGlite 0.5.6) on wasm32-…`. */
const SHARED_SESSION_ENGINE = /\(PGlite\b/i;

/**
 * Put back what a client tool left set on a database that is one session
 * every connection shares, and do nothing on any other.
 *
 * The managed development database is PGlite: one session behind a socket
 * server, so what `pg_dump` sets for itself — `search_path` emptied,
 * `row_security` off, `PREPARE dumpEnumType …` — stays set for every client
 * after it, a running `cora dev` included. One `cora db backup` there left
 * every API request answering 500 "table does not exist", a restart did not
 * help (the database outlives `cora dev`), and the next backup failed on
 * `prepared statement "dumpenumtype" already exists`.
 *
 * `RESET ALL` and `DEALLOCATE ALL`, not `DISCARD ALL`: that would also drop
 * the `LISTEN` a running `cora dev`'s realtime holds on the same session.
 * Best effort: it runs after the tool, whose own outcome is what the caller
 * reports.
 */
export async function resetSharedSession(connectionString: string): Promise<void> {
    const { Client } = await import("pg");
    const client = new Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 15_000 });
    client.on("error", () => undefined);
    try {
        await client.connect();
        const { rows } = await client.query<{ version: string }>("SELECT version() AS version");
        if (!SHARED_SESSION_ENGINE.test(rows[0]?.version ?? "")) return;
        await client.query("RESET ALL");
        await client.query("DEALLOCATE ALL");
    } catch {
        // Nothing to add to the tool's own result; see above.
    } finally {
        await client.end().catch(() => undefined);
    }
}

export interface PreflightResult extends VersionCompatibility {
    bin: string;
    toolMajor: number | null;
    serverMajor: number | null;
}

/**
 * Verify the requested client tool exists and its major version is
 * compatible with the live server. Throws {@link BackupToolError} — with a
 * doctor-style hint — when the binary is missing.
 */
export async function preflight(
    tool: "pg_dump" | "pg_restore",
    connectionString: string,
    env: Record<string, string | undefined> = process.env
): Promise<PreflightResult> {
    const bin = resolvePgBinary(tool, env);
    if (!bin) {
        throw new BackupToolError(
            `Could not find the '${tool}' binary.`,
            `Install the PostgreSQL client tools (e.g. 'brew install libpq' or 'apt-get install postgresql-client'), ` +
            `or set ${tool === "pg_dump" ? "PG_DUMP_PATH" : "PG_RESTORE_PATH"} to its full path.`
        );
    }
    const [toolMajor, serverMajor] = await Promise.all([
        detectToolMajor(bin),
        getServerVersionMajor(connectionString)
    ]);
    const compat = checkToolServerCompatibility(toolMajor, serverMajor);
    return { bin, toolMajor, serverMajor, ...compat };
}

export interface BackupResult {
    /** Absolute path of the produced dump file on local disk. */
    localFile: string;
    fileName: string;
    sizeBytes: number;
    /**
     * Absolute path of the `.globals.sql` sidecar holding cluster-wide roles
     * (present unless globals capture was disabled or unavailable).
     */
    globalsFile?: string;
    globalsSizeBytes?: number;
}

/**
 * Produce a custom-format dump on local disk. When `outDir` is omitted the
 * files go into a new directory of their own under the OS temp directory
 * (used by the upload path, which removes that directory afterwards). A failed
 * dump removes it here.
 *
 * Alongside the `-Fc` dump it writes a `<name>.globals.sql` sidecar via
 * `pg_dumpall --globals-only` so the roles the dump's GRANT/RLS statements
 * depend on can be recreated on restore. Set `includeGlobals: false` to skip
 * it (e.g. when the caller has no privilege to read cluster globals).
 *
 * Both are written under a `.partial` name and renamed once they are complete
 * and `pg_restore`, where there is one, can read the dump. A process killed
 * before that (a deploy, an OOM kill) leaves no file with a backup's name:
 * retention ranks by name alone, and would keep it over a real backup. What
 * such a run left in `outDir` is removed by a later one.
 */
export async function createDump(opts: {
    connectionString: string;
    dbName: string;
    outDir?: string;
    fileName?: string;
    excludeSchemas?: string[];
    noOwner?: boolean;
    inheritStdio?: boolean;
    includeGlobals?: boolean;
    env?: Record<string, string | undefined>;
    /**
     * Dump with row security left on, reading as this identity.
     *
     * The escape hatch for a managed Postgres, where the dumping role owns
     * nothing and has no `BYPASSRLS`. Off by default, and deliberately so: with
     * row security on, `pg_dump` stops erroring on rows it cannot see and
     * simply omits them. See {@link RowSecurityIdentity}.
     */
    rowSecurity?: RowSecurityIdentity;
}): Promise<BackupResult> {
    const env = opts.env ?? process.env;
    const bin = resolvePgBinary("pg_dump", env);
    if (!bin) {
        throw new BackupToolError(
            "Could not find the 'pg_dump' binary.",
            "Install the PostgreSQL client tools or set PG_DUMP_PATH."
        );
    }
    const execa = await loadExeca();

    const fileName = opts.fileName ?? buildBackupFilename(opts.dbName);
    if (!opts.outDir) await removeStaleTempDirs(os.tmpdir());
    const outDir = opts.outDir ?? fs.mkdtempSync(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
    fs.mkdirSync(outDir, { recursive: true });
    const localFile = path.join(outDir, fileName);
    if (opts.outDir) await removeStalePartials(outDir);
    const partialSuffix = `.${process.pid}-${randomBytes(4).toString("hex")}.partial`;
    const partialFile = localFile + partialSuffix;
    createOwnerOnly(partialFile);

    const tool = libpqInvocation(opts.connectionString, env);
    const args = buildPgDumpArgs({
        connectionString: tool.connectionString,
        outFile: partialFile,
        excludeSchemas: opts.excludeSchemas,
        noOwner: opts.noOwner,
        rowSecurity: opts.rowSecurity
    });

    // `PGOPTIONS` is the only way to set a GUC on a tool that takes no SQL.
    // Built from the same object that added `--enable-row-security`, so the
    // flag cannot travel without the identity that makes it safe.
    const dumpEnv: Record<string, string> = { ...tool.env };
    if (opts.rowSecurity) {
        dumpEnv.PGOPTIONS = [env.PGOPTIONS, buildRowSecurityPgOptions(opts.rowSecurity)]
            .filter(Boolean).join(" ");
    }

    const globalsFile = globalsFileForDump(localFile);
    const partialGlobalsFile = globalsFile + partialSuffix;
    const stopTouching = keepPartialsFresh([partialFile, partialGlobalsFile]);
    try {
        try {
            await execa(bin, args, {
                stdio: opts.inheritStdio ? "inherit" : "pipe",
                env: dumpEnv
            });
        } catch (error) {
            // The RLS failure names a table and no cause. Replace it with the
            // cause and the two ways out; anything else is re-thrown untouched.
            const diagnosis = diagnoseRowSecurityDumpFailure(error);
            if (!diagnosis) throw toolFailure("pg_dump", error, opts.inheritStdio);
            throw new BackupToolError(
                diagnosis,
                "Run `cora db backup --help` for the flag, and read what it says about partial dumps."
            );
        } finally {
            await resetSharedSession(opts.connectionString);
        }

        if (opts.includeGlobals !== false) {
            const dumpallBin = resolvePgBinary("pg_dumpall", env);
            if (!dumpallBin) {
                throw new BackupToolError(
                    "Could not find the 'pg_dumpall' binary needed to capture cluster roles.",
                    "Install the PostgreSQL client tools or set PG_DUMPALL_PATH. " +
                    "To take a role-incomplete backup anyway, pass includeGlobals: false."
                );
            }
            createOwnerOnly(partialGlobalsFile);
            try {
                await execa(
                    dumpallBin,
                    buildPgDumpallGlobalsArgs({ connectionString: tool.connectionString, outFile: partialGlobalsFile }),
                    { stdio: opts.inheritStdio ? "inherit" : "pipe", env: tool.env }
                );
            } catch (error) {
                throw toolFailure("pg_dumpall", error, opts.inheritStdio);
            } finally {
                await resetSharedSession(opts.connectionString);
            }
        }

        // Without `pg_restore` there is nothing to check with. The scheduled
        // backup and `cora db backup` refuse that themselves.
        if (resolvePgBinary("pg_restore", env)) {
            const check = await validateDump(partialFile, env);
            if (!check.ok) {
                throw new BackupToolError(
                    `The backup failed validation and was discarded: ${check.reason}`,
                    "The dump was corrupt or truncated, so nothing was kept. Investigate before relying on this destination."
                );
            }
        }

        // The sidecar first: the dump's name is what makes the pair a backup.
        if (opts.includeGlobals !== false) fs.renameSync(partialGlobalsFile, globalsFile);
        fs.renameSync(partialFile, localFile);
    } catch (error) {
        // The pair goes together: a dump without its roles sidecar restores
        // without the roles its GRANT and RLS statements need.
        discardPartialDump(partialGlobalsFile);
        discardPartialDump(partialFile);
        if (!opts.outDir) fs.rmSync(outDir, { recursive: true, force: true });
        throw error;
    } finally {
        stopTouching();
    }

    const result: BackupResult = { localFile, fileName, sizeBytes: fs.statSync(localFile).size };
    if (opts.includeGlobals !== false) {
        result.globalsFile = globalsFile;
        result.globalsSizeBytes = fs.statSync(globalsFile).size;
    }
    return result;
}

/**
 * What a dump tool's failure says. On a terminal the tool has printed its own
 * error, and execa's repeats a command line the reader cannot act on, without
 * saying whether a backup is there.
 */
function toolFailure(tool: "pg_dump" | "pg_dumpall", error: unknown, inheritStdio: boolean | undefined): unknown {
    // No exit code: it never started, or was killed, and has printed nothing.
    const exited = error instanceof Error && "exitCode" in error && typeof error.exitCode === "number";
    return inheritStdio && exited ? new BackupToolError(`${tool} stopped on the error above. No backup was written.`) : error;
}

/** The names {@link createDump} writes under before a dump is complete, and no others. */
const PARTIAL_FILE = /\.(?:dump|globals\.sql)\.\d+-[0-9a-f]{8}\.partial$/;

/** How often a running dump marks its partial files as in use. */
const PARTIAL_TOUCH_INTERVAL_MS = 60_000;

/** A partial file nothing has touched for this long belongs to a run that died. */
const PARTIAL_STALE_AFTER_MS = 60 * 60_000;

/**
 * Keep the partial files' mtime current until the returned function is called.
 *
 * `pg_dump` can go a long time without writing, waiting for a lock for one. The
 * mtime is the sign of life rather than the process id in the name, because a
 * backup folder is often a volume shared by containers or machines, and a
 * process id says nothing outside its own.
 */
function keepPartialsFresh(files: string[]): () => void {
    const timer = setInterval(() => {
        const now = new Date();
        // The sidecar does not exist until the dump is done.
        for (const file of files) fs.promises.utimes(file, now, now).catch(() => undefined);
    }, PARTIAL_TOUCH_INTERVAL_MS);
    timer.unref();
    return () => clearInterval(timer);
}

/** Remove what killed runs left in `dir`. Best effort: it must not stop a backup. */
async function removeStalePartials(dir: string): Promise<void> {
    const names = await fs.promises.readdir(dir).catch((): string[] => []);
    for (const name of names) {
        if (!PARTIAL_FILE.test(name)) continue;
        const file = path.join(dir, name);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > PARTIAL_STALE_AFTER_MS) discardPartialDump(file);
    }
}

/** Remove what this process was writing in `dir` when it is stopped: a dump is as large as the database. */
export function discardOwnPartials(dir: string): void {
    let names: string[] = [];
    try {
        names = fs.readdirSync(dir);
    } catch {
        // Not made yet.
    }
    for (const name of names) {
        if (PARTIAL_FILE.test(name) && name.includes(`.${process.pid}-`)) discardPartialDump(path.join(dir, name));
    }
}

const TEMP_DIR_PREFIX = "corabase-backup-";

/** A directory `mkdtemp` made for {@link createDump}, and what it can hold. */
const TEMP_DIR = /^corabase-backup-[A-Za-z0-9]{6}$/;
const TEMP_DIR_FILE = /\.(?:dump|globals\.sql)(?:\.\d+-[0-9a-f]{8}\.partial)?$/;

/**
 * Longer than {@link PARTIAL_STALE_AFTER_MS}: a finished dump is not touched
 * while it uploads. Shorter than a day, so a nightly backup removes what the
 * one before it left.
 */
const TEMP_DIR_STALE_AFTER_MS = 12 * 60 * 60_000;

/**
 * Remove the directories killed runs left under the temp directory, each with
 * a dump of every row in it. Best effort, like {@link removeStalePartials}, and
 * only what is certainly ours: the directory is shared with everything else.
 */
async function removeStaleTempDirs(tmp: string): Promise<void> {
    const entries = await fs.promises.readdir(tmp, { withFileTypes: true }).catch((): fs.Dirent[] => []);
    for (const entry of entries) {
        if (!entry.isDirectory() || !TEMP_DIR.test(entry.name)) continue;
        const dir = path.join(tmp, entry.name);
        try {
            const files = await fs.promises.readdir(dir);
            if (!files.every(file => TEMP_DIR_FILE.test(file))) continue;
            const stats = await Promise.all([dir, ...files.map(file => path.join(dir, file))].map(file => fs.promises.stat(file)));
            if (stats.some(stat => Date.now() - stat.mtimeMs <= TEMP_DIR_STALE_AFTER_MS)) continue;
            await fs.promises.rm(dir, { recursive: true, force: true });
        } catch {
            // Another user's, or gone already.
        }
    }
}

/**
 * Create `file` empty and readable by its owner only, before a tool writes it.
 *
 * A dump holds every row, and the `.globals.sql` sidecar every role's password
 * hash. pg_dump and pg_dumpall create their `--file=` target with the
 * process's umask — 0644 on most machines, readable by every user — and keep
 * the mode of a file that is already there. Created 0600 first, the file is
 * never readable by anyone else, not even while the dump runs; chmod-ing it
 * afterwards would leave it open for as long as that takes.
 */
function createOwnerOnly(file: string): void {
    fs.closeSync(fs.openSync(file, "w", 0o600));
    fs.chmodSync(file, 0o600);
}

/**
 * Cheap integrity check on a freshly written dump: it must be non-empty and
 * `pg_restore --list` must parse its table of contents without error. Used
 * before pruning older backups so a corrupt-but-exit-0 dump never becomes
 * the reason the last good backup is deleted.
 */
export async function validateDump(
    localFile: string,
    env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; reason?: string }> {
    if (!fs.existsSync(localFile)) {
        return { ok: false, reason: `Dump file does not exist: ${localFile}` };
    }
    if (fs.statSync(localFile).size === 0) {
        return { ok: false, reason: "Dump file is empty (0 bytes)." };
    }
    const bin = resolvePgBinary("pg_restore", env);
    if (!bin) {
        // Can't verify without pg_restore; treat as inconclusive-but-fail so
        // pruning doesn't proceed on an unverified dump.
        return { ok: false, reason: "Could not find 'pg_restore' to verify the dump." };
    }
    const execa = await loadExeca();
    try {
        await execa(bin, buildPgRestoreListArgs(localFile), {
            stdio: "pipe",
            env: { ...(env as Record<string, string>) }
        });
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: `pg_restore --list failed: ${err instanceof Error ? err.message : String(err)}` };
    }
}

/**
 * Replay a `pg_dumpall --globals-only` script to recreate cluster roles
 * before a restore, so the dump's GRANT/RLS statements (which reference
 * `cora_user` and any owner roles) actually apply. Runs statement by
 * statement and tolerates per-statement failures — on a same-cluster restore
 * the roles usually already exist (`CREATE ROLE` → "already exists"), and on
 * a managed provider an `ALTER ROLE <superuser>` may be refused; neither
 * should abort role recreation. Returns how many statements applied vs were
 * skipped.
 */
export async function applyGlobals(
    connectionString: string,
    globalsSql: string,
    log: (message: string) => void = () => {}
): Promise<{ applied: number; skipped: number }> {
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    client.on("error", () => undefined);
    await client.connect();
    try {
        return await applyGlobalsWith(
            async (sql) => { await client.query(sql); },
            globalsSql,
            log
        );
    } finally {
        await client.end();
    }
}

/**
 * Restore a custom-format dump into the database named by
 * `connectionString`. Destructive when `clean` is set (drops objects
 * first). Never called automatically — the CLI gates it behind explicit
 * confirmation.
 *
 * Runs with `--exit-on-error` by default: a restore that logs-and-continues
 * past a failed GRANT (because a role was missing) reports success with RLS
 * un-enforced. Callers should recreate roles first (see {@link applyGlobals})
 * and only set `exitOnError: false` deliberately.
 */
export async function restoreDump(opts: {
    connectionString: string;
    inputFile: string;
    clean?: boolean;
    noOwner?: boolean;
    exitOnError?: boolean;
    inheritStdio?: boolean;
    env?: Record<string, string | undefined>;
}): Promise<void> {
    const env = opts.env ?? process.env;
    const bin = resolvePgBinary("pg_restore", env);
    if (!bin) {
        throw new BackupToolError(
            "Could not find the 'pg_restore' binary.",
            "Install the PostgreSQL client tools or set PG_RESTORE_PATH."
        );
    }
    const tool = libpqInvocation(opts.connectionString, env);
    const args = buildPgRestoreArgs({
        connectionString: tool.connectionString,
        inputFile: opts.inputFile,
        clean: opts.clean,
        noOwner: opts.noOwner,
        exitOnError: opts.exitOnError
    });
    const execa = await loadExeca();
    try {
        await execa(bin, args, {
            stdio: opts.inheritStdio ? "inherit" : "pipe",
            env: tool.env
        });
    } finally {
        await resetSharedSession(opts.connectionString);
    }
}

/**
 * A `restore --clean` that stopped, and so was rolled back whole.
 *
 * `tool` is the one that stopped it: `pg_restore`, writing the dump's script,
 * or `psql`, running it. `lockTimeout` when what `psql` stopped on was the
 * wait for a lock — `CLEAN_LOCK_TIMEOUT` in `pg-tools.ts`.
 */
export class CleanRestoreFailed extends Error {
    constructor(
        readonly tool: "pg_restore" | "psql",
        readonly exitCode: number | undefined,
        readonly lockTimeout: boolean
    ) {
        super(`${tool} exited with code ${exitCode ?? "unknown"}`);
        this.name = "CleanRestoreFailed";
    }
}

/**
 * Restore a dump over what the database holds, as one transaction:
 * {@link cleanRestorePrelude} first, then the dump as `pg_restore` writes it
 * for `psql`, and the `COMMIT` only after the last of it.
 *
 * One unit, so it either replaces what the dump holds or changes nothing:
 * `pg_restore --clean` runs each statement on its own, so the drops it starts
 * with had all happened when a later one failed — and its plain `DROP SCHEMA
 * rebase` fails on any table the backup lacks, which left a database with
 * every table dropped and nothing restored. Here a failure anywhere —
 * `pg_restore` cannot read the archive, a statement fails, the connection
 * drops — ends the transaction without a `COMMIT`, and Postgres rolls it back.
 *
 * Throws {@link CleanRestoreFailed} when it did not commit.
 */
export async function restoreDumpReplacing(opts: {
    connectionString: string;
    inputFile: string;
    objects: DumpObjects;
    noOwner?: boolean;
    inheritStdio?: boolean;
    env?: Record<string, string | undefined>;
}): Promise<void> {
    const env = opts.env ?? process.env;
    const restoreBin = resolvePgBinary("pg_restore", env);
    const psqlBin = resolvePgBinary("psql", env);
    if (!restoreBin || !psqlBin) {
        const tool = restoreBin ? "psql" : "pg_restore";
        throw new BackupToolError(
            `Could not find the '${tool}' binary${tool === "psql" ? ", which runs a --clean restore as one transaction" : ""}.`,
            `Install the PostgreSQL client tools or set ${pgToolVariable(tool)}.`
        );
    }
    const tool = libpqInvocation(opts.connectionString, env);
    const execa = await loadExeca();

    const script = execa(restoreBin, buildPgRestoreScriptArgs({ inputFile: opts.inputFile, noOwner: opts.noOwner }), {
        stdin: "ignore",
        stdout: "pipe",
        stderr: opts.inheritStdio ? "inherit" : "ignore",
        buffer: false,
        reject: false,
        env: tool.env
    });
    // stdout is the rows of the script's own `SELECT`s (`set_config`,
    // `setval`), which say nothing. stderr is shown as it arrives and kept, to
    // tell a lock timeout from anything else.
    const apply = execa(psqlBin, buildPsqlScriptArgs(tool.connectionString), {
        stdin: "pipe",
        stdout: "ignore",
        stderr: opts.inheritStdio ? ["pipe", "inherit"] : "pipe",
        reject: false,
        env: tool.env
    });

    const sink = apply.stdin;
    const source = script.stdout;
    if (!sink || !source) throw new BackupToolError("Could not connect pg_restore to psql.");
    // psql stops reading at its first error, and the script behind it must not
    // wait on a pipe nobody drains.
    sink.on("error", () => undefined);
    apply.once("exit", () => {
        source.unpipe(sink);
        source.resume();
        script.kill();
    });

    sink.write(["BEGIN", ...cleanRestorePrelude(opts.objects)].map((statement) => `${statement};\n`).join(""));
    source.pipe(sink, { end: false });

    const written = await script;
    const committed = written.exitCode === 0 && sink.writable;
    sink.end(committed ? "COMMIT;\n" : undefined);
    const applied = await apply;
    await resetSharedSession(opts.connectionString);

    if (applied.exitCode !== 0) {
        const stderr = typeof applied.stderr === "string" ? applied.stderr : "";
        throw new CleanRestoreFailed("psql", applied.exitCode, /lock timeout/i.test(stderr));
    }
    if (!committed) throw new CleanRestoreFailed("pg_restore", written.exitCode, false);
}

/**
 * What `restore --clean` drops that the backup does not hold, so it can say
 * so before it runs: what a schema the backup replaces whole holds that it has
 * no copy of — tables, views, sequences, functions, procedures, aggregates,
 * types and domains — and the views and foreign keys elsewhere that reference
 * one of the relations it replaces. As `<kind> <name>`.
 *
 * A function is matched by its name, so an overload the backup lacks beside
 * one it holds is not named. Sequences a column owns go with their table,
 * and what an extension owns with the extension, so neither is named.
 *
 * None for a database that does not exist yet.
 */
export async function findCleanExtras(connectionString: string, objects: DumpObjects): Promise<string[]> {
    const schemas = objects.schemas.filter((schema) => schema !== "public");
    if (schemas.length === 0 && objects.relations.length === 0) return [];
    const { routines, types } = objects;
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    client.on("error", () => undefined);
    try {
        await client.connect();
    } catch (err) {
        // 3D000: the database does not exist yet, as `--create-db` finds it.
        if (err instanceof Error && "code" in err && err.code === "3D000") return [];
        throw err;
    }
    try {
        const { rows } = await client.query<{ kind: string; name: string }>(
            `WITH dumped AS (
                 SELECT c.oid
                   FROM pg_class c
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                   JOIN unnest($2::text[], $3::text[]) AS d(schema_name, rel_name)
                     ON d.schema_name = n.nspname AND d.rel_name = c.relname
             )
             SELECT kind, name FROM (
                 SELECT CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view'
                                       WHEN 'f' THEN 'foreign table' WHEN 'S' THEN 'sequence' ELSE 'table' END AS kind,
                        n.nspname || '.' || c.relname AS name
                   FROM pg_class c
                   JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = ANY($1::text[])
                    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                    AND c.oid NOT IN (SELECT oid FROM dumped)
                    AND NOT (c.relkind = 'S' AND EXISTS (
                        SELECT 1 FROM pg_depend owner
                         WHERE owner.classid = 'pg_class'::regclass AND owner.objid = c.oid
                           AND owner.deptype IN ('a', 'i')))
                 UNION
                 SELECT CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' ELSE 'function' END,
                        n.nspname || '.' || p.proname
                   FROM pg_proc p
                   JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = ANY($1::text[])
                    AND (n.nspname, p.proname) NOT IN (SELECT * FROM unnest($4::text[], $5::text[]))
                    AND NOT EXISTS (
                        SELECT 1 FROM pg_depend owner
                         WHERE owner.classid = 'pg_proc'::regclass AND owner.objid = p.oid
                           AND owner.deptype IN ('e', 'i'))
                 UNION
                 SELECT CASE t.typtype WHEN 'd' THEN 'domain' ELSE 'type' END,
                        n.nspname || '.' || t.typname
                   FROM pg_type t
                   JOIN pg_namespace n ON n.oid = t.typnamespace
                  WHERE n.nspname = ANY($1::text[])
                    AND (t.typtype IN ('e', 'd', 'r')
                         OR (t.typtype = 'c' AND EXISTS (
                             SELECT 1 FROM pg_class tc WHERE tc.oid = t.typrelid AND tc.relkind = 'c')))
                    AND (n.nspname, t.typname) NOT IN (SELECT * FROM unnest($6::text[], $7::text[]))
                    AND NOT EXISTS (
                        SELECT 1 FROM pg_depend owner
                         WHERE owner.classid = 'pg_type'::regclass AND owner.objid = t.oid
                           AND owner.deptype = 'e')
                 UNION
                 SELECT 'view', vn.nspname || '.' || v.relname
                   FROM pg_depend dep
                   JOIN pg_rewrite r ON r.oid = dep.objid AND dep.classid = 'pg_rewrite'::regclass
                   JOIN pg_class v ON v.oid = r.ev_class
                   JOIN pg_namespace vn ON vn.oid = v.relnamespace
                  WHERE dep.refobjid IN (SELECT oid FROM dumped)
                    AND v.oid NOT IN (SELECT oid FROM dumped)
                    AND NOT vn.nspname = ANY($1::text[])
                 UNION
                 SELECT 'foreign key', con.conname || ' on ' || cn.nspname || '.' || cr.relname
                   FROM pg_constraint con
                   JOIN pg_class cr ON cr.oid = con.conrelid
                   JOIN pg_namespace cn ON cn.oid = cr.relnamespace
                  WHERE con.contype = 'f'
                    AND con.confrelid IN (SELECT oid FROM dumped)
                    AND con.conrelid NOT IN (SELECT oid FROM dumped)
                    AND NOT cn.nspname = ANY($1::text[])
             ) extra
             ORDER BY name`,
            [
                schemas,
                objects.relations.map((r) => r.schema), objects.relations.map((r) => r.name),
                routines.map((r) => r.schema), routines.map((r) => r.name),
                types.map((t) => t.schema), types.map((t) => t.name)
            ]
        );
        return rows.map((row) => `${row.kind} ${row.name}`);
    } finally {
        await client.end();
    }
}

/** The schemas and tables a dump creates, from `pg_restore --list`. See {@link parseDumpObjects}. */
export async function readDumpObjects(
    inputFile: string,
    env: Record<string, string | undefined> = process.env
): Promise<DumpObjects> {
    const bin = resolvePgBinary("pg_restore", env);
    if (!bin) {
        throw new BackupToolError(
            "Could not find the 'pg_restore' binary.",
            "Install the PostgreSQL client tools or set PG_RESTORE_PATH."
        );
    }
    const toolEnv = Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    );
    let listed: string;
    const execa = await loadExeca();
    try {
        // `--create` lists the database's own entry too, which names its owner.
        ({ stdout: listed } = await execa(bin, ["--create", ...buildPgRestoreListArgs(inputFile)], { stdio: "pipe", env: toolEnv }));
    } catch (err) {
        // execa's message is the command line and pg_restore's stderr, which
        // tells the reader neither what is wrong with the file nor that
        // nothing has happened yet.
        const stderr = err instanceof Error && "stderr" in err && typeof err.stderr === "string" ? err.stderr : "";
        const { message, hint } = describeUnreadableDump(path.basename(inputFile), stderr);
        throw new BackupToolError(message, hint);
    }
    return parseDumpObjects(listed);
}

/**
 * What `db restore` says of a file whose table of contents pg_restore cannot
 * read: before anything is restored, so nothing has changed.
 *
 * `pgRestoreStderr` is what `pg_restore --list` printed. Its first error line
 * is quoted, so the reader sees the tool's own words too.
 */
export function describeUnreadableDump(file: string, pgRestoreStderr: string): { message: string; hint: string } {
    const said = pgRestoreStderr.split("\n")
        .map(line => line.replace(/^pg_restore:\s*(?:error:\s*)?/, "").trim())
        .find(line => line.length > 0);
    const quoted = said ? ` (pg_restore: ${said})` : "";
    const unchanged = "Nothing was restored or changed.";
    const elsewhere = "Restore from another backup (`cora db backups list` lists them), or copy this one again from where it came from.";

    if (said && /unsupported version \(([\d.]+)\) in file header/.test(said)) {
        return {
            message: `${file} was written by a newer pg_dump than this pg_restore reads${quoted}. ${unchanged}`,
            hint: "Install the PostgreSQL client tools of the version that wrote it, or set PG_RESTORE_PATH to that pg_restore."
        };
    }
    if (said && /does not appear to be a valid archive/.test(said)) {
        return {
            message: `${file} is not a backup pg_restore can read${quoted}. \`cora db restore\` takes the .dump files \`cora db backup\` writes. ${unchanged}`,
            hint: elsewhere
        };
    }
    if (said && /end of file|too short/.test(said)) {
        return {
            message: `${file} is truncated: it ends before pg_restore can read what it holds${quoted}. ` +
                "A copy or download that did not finish, or a disk that filled while it was written, leaves a file like this. " +
                unchanged,
            hint: elsewhere
        };
    }
    return {
        message: `${file} cannot be read as a backup${quoted}: it is damaged, or not a pg_dump archive. ${unchanged}`,
        hint: elsewhere
    };
}

/**
 * Which of a dump's schemas and tables the target database already holds,
 * as `schema <name>` / `table <schema>.<name>`: what a restore without
 * `--clean` would stop on. `public` is left out of the schemas — every
 * database has it, and pg_restore does not create it. None for a database
 * that does not exist yet.
 */
export async function findRestoreConflicts(connectionString: string, objects: DumpObjects): Promise<string[]> {
    const schemas = objects.schemas.filter((schema) => schema !== "public");
    if (schemas.length === 0 && objects.tables.length === 0) return [];
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    client.on("error", () => undefined);
    try {
        await client.connect();
    } catch (err) {
        // 3D000: the database does not exist yet, as `--create-db` finds it.
        if (err instanceof Error && "code" in err && err.code === "3D000") return [];
        throw err;
    }
    try {
        const existingSchemas = await client.query<{ nspname: string }>(
            "SELECT nspname FROM pg_namespace WHERE nspname = ANY($1::text[]) ORDER BY nspname",
            [schemas]
        );
        const existingTables = await client.query<{ nspname: string; relname: string }>(
            `SELECT n.nspname, c.relname
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
               JOIN unnest($1::text[], $2::text[]) AS d(schema_name, table_name)
                 ON d.schema_name = n.nspname AND d.table_name = c.relname
              WHERE c.relkind IN ('r', 'p')
              ORDER BY n.nspname, c.relname`,
            [objects.tables.map((t) => t.schema), objects.tables.map((t) => t.table)]
        );
        return [
            ...existingSchemas.rows.map((row) => `schema ${row.nspname}`),
            ...existingTables.rows.map((row) => `table ${row.nspname}.${row.relname}`)
        ];
    } finally {
        await client.end();
    }
}

/** Refuse a database the restore could create and then not connect to. */
export function assertDatabaseName(dbName: string): void {
    if (connectionCanName(dbName)) return;
    throw new BackupToolError(
        `Invalid database name: "${dbName}"`,
        "A connection string would read it as another name. Use letters, digits, '-' and '_'."
    );
}

/**
 * Create a database (if absent) by connecting to the maintenance
 * `postgres` database. Used by `restore --create-db`.
 */
export async function ensureDatabaseExists(
    adminConnectionString: string,
    dbName: string
): Promise<boolean> {
    const { Client } = await import("pg");
    const parsed = new URL(adminConnectionString);
    parsed.pathname = "/postgres";
    const client = new Client({ connectionString: parsed.toString() });
    client.on("error", () => undefined);
    await client.connect();
    try {
        const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
        if (existing.rowCount && existing.rowCount > 0) {
            return false;
        }
        assertDatabaseName(dbName);
        await client.query(`CREATE DATABASE ${quoteIdentifier(dbName)}`);
        return true;
    } finally {
        await client.end();
    }
}

/**
 * Give a database `restore --create-db` made to the role that owned the one in
 * the backup. pg_restore sets the owner of everything in the database, and of
 * the database itself only when it creates it.
 *
 * Restored by an administrator into a new server, it stayed the
 * administrator's, and the app's role could create no schema in it: the server
 * refused to start with "permission denied for database".
 *
 * @returns whether the owner is now that role. Not when this connection may not
 * say so, or the role is not there.
 */
export async function setDatabaseOwner(connectionString: string, dbName: string, owner: string): Promise<boolean> {
    const { Client } = await import("pg");
    const client = new Client({ connectionString });
    client.on("error", () => undefined);
    await client.connect();
    try {
        const current = await client.query<{ owner: string }>(
            "SELECT pg_catalog.pg_get_userbyid(datdba) AS owner FROM pg_catalog.pg_database WHERE datname = $1",
            [dbName]
        );
        if (current.rows[0]?.owner === owner) return true;
        await client.query(`ALTER DATABASE ${quoteIdentifier(dbName)} OWNER TO ${quoteIdentifier(owner)}`);
        return true;
    } catch (err) {
        // 42501: not allowed to. 42704: a role the sidecar did not bring.
        if (err instanceof Error && "code" in err && (err.code === "42501" || err.code === "42704")) return false;
        throw err;
    } finally {
        await client.end();
    }
}

/**
 * Upload a local dump to object storage under the destination's prefix.
 * Backups may contain secrets/PII, so the object is written with a
 * private/octet-stream content type; bucket-level ACLs must stay private.
 */
export async function uploadBackup(
    storage: StorageController,
    localFile: string,
    dest: Extract<BackupDestination, { kind: "s3" | "gcs" }>
): Promise<{ key: string; storageUrl: string }> {
    const fileName = path.basename(localFile);
    const key = joinStorageKey(dest.prefix, fileName);
    // Backed by the dump on disk, not read into memory: the built-in
    // controllers write it a chunk (S3: a multipart part) at a time. Read with
    // `readFileSync` and copied into a `File`, a dump was held three or four
    // times over in the process running the cron, and one over 2 GiB could
    // not be read at all (`ERR_FS_FILE_TOO_LARGE`), so it never uploaded.
    const file = new File([await fs.openAsBlob(localFile)], fileName, { type: "application/octet-stream" });
    // Not held to the controller's upload limits: `maxFileSize` (50 MB unless
    // set) and `allowedMimeTypes` say what a user may upload, and the CLI and
    // the documented cron build their controller without either. Held to
    // them, every dump over 50 MB failed with PAYLOAD_TOO_LARGE.
    const result = await storage.putObject({
        file,
        key,
        bucket: dest.bucket,
        metadata: { "corabase-backup": "1" }
    }, { uploadLimits: false });
    return { key, storageUrl: result.storageUrl };
}

/** Stats in flight at once while listing a local backup folder. */
const LOCAL_STAT_CONCURRENCY = 32;

/** `fn` over `items`, at most `limit` at a time; results in input order. */
async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/**
 * List existing backups at a destination. For local destinations reads the
 * directory; for object storage lists the prefix via the controller.
 */
export async function listBackups(
    dest: BackupDestination,
    storage?: StorageController
): Promise<BackupObject[]> {
    if (dest.kind === "local") {
        // Asynchronous throughout, a few stats at a time: retention lists the
        // folder after every scheduled backup, inside the server process, and
        // a year of hourly backups is 8,760 dumps stat'ed one by one.
        const stat = await fs.promises.stat(dest.path).catch(() => null);
        if (!stat) return [];
        const dir = stat.isDirectory() ? dest.path : path.dirname(dest.path);
        const dumps = (await fs.promises.readdir(dir)).filter((f) => f.endsWith(".dump"));
        const stats = await mapBounded(dumps, LOCAL_STAT_CONCURRENCY, (f) => fs.promises.stat(path.join(dir, f)));
        return dumps
            .map((f, i) => {
                const createdAt = parseBackupTimestamp(f) ?? stats[i].mtime;
                return { key: path.join(dir, f), createdAt, sizeBytes: stats[i].size };
            })
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    }

    if (!storage) {
        throw new BackupToolError(
            `Listing ${dest.kind} backups requires a configured storage backend.`
        );
    }
    // The server's lister, not a second copy of it: a listing is paged, in
    // ascending key order, and this one read a single page of 1,000 — the
    // OLDEST backups — so `cora db backups list` stopped showing new ones,
    // and retention ranked a page that held none of the newest. The two copies
    // had already drifted apart once (over the roles sidecar).
    const { listBackupObjects } = await import("@corabase/server");
    const listed = await listBackupObjects(dest, storage);
    return listed.map((info) => ({
        key: info.key,
        createdAt: info.createdAt ? new Date(info.createdAt) : undefined
    }));
}

/**
 * Apply a retention policy to a destination, deleting the backups selected
 * by {@link selectBackupsToPrune}. Returns the keys that were removed.
 */
export async function pruneBackups(
    dest: BackupDestination,
    options: RetentionOptions,
    storage?: StorageController
): Promise<string[]> {
    // Only backups this tool named. A local listing dates any `.dump` by its
    // mtime, so a foreign dump in the folder — a manual pg_dump, another
    // tool's — was ranked like a backup: pruned once old enough, and counted
    // in `keepMinimum` while new, pushing a real backup out of retention.
    const backups = (await listBackups(dest, storage))
        .filter((backup) => parseBackupTimestamp(backup.key) !== null);
    const toDelete = selectBackupsToPrune(backups, options);

    // Delete each dump together with its `.globals.sql` sidecar (pruneWith
    // handles the pairing + best-effort sidecar). The deleter rejects on a
    // missing key so pruneWith can swallow an absent sidecar.
    const deleteObject =
        dest.kind === "local"
            ? async (key: string) => {
                if (!fs.existsSync(key)) throw new Error(`not found: ${key}`);
                fs.unlinkSync(key);
            }
            : async (key: string) => {
                if (!storage) throw new BackupToolError("Storage backend required to prune object backups.");
                await storage.deleteObject(key, dest.bucket);
            };

    await pruneWith(toDelete, deleteObject);
    return toDelete;
}
