/**
 * Ctrl-C during `cora db backup` and `cora db restore`.
 *
 * Both ended without a word of their own. A backup left a partial file as large
 * as what `pg_dump` had written, and a restore did not say whether the database
 * was untouched or held half of the backup.
 */
import fs from "fs";
import os from "os";
import path from "path";

/** Runs in place of `pg_dump`; it never returns, as a long dump does not. */
let toolStarted: (() => void) | undefined;
jest.mock("execa", () => ({
    execa: jest.fn(async (_bin: string, args: string[]) => {
        const target = args.find(arg => arg.startsWith("--file="))?.slice("--file=".length);
        if (target) jest.requireActual<typeof import("fs")>("fs").writeFileSync(target, "half a dump");
        toolStarted?.();
        await new Promise(() => undefined);
    })
}));
/** The restore target, before `--create-db` makes it. */
jest.mock("pg", () => ({
    ...jest.requireActual("pg"),
    Client: class {
        on(): void { /* nothing to report */ }
        async connect(): Promise<void> {
            throw Object.assign(new Error("database does not exist"), { code: "3D000" });
        }
        async end(): Promise<void> { /* never opened */ }
    }
}));
jest.mock("../src/cli-errors", () => ({
    ...jest.requireActual("../src/cli-errors"),
    checkDatabaseConnectivity: jest.fn(async () => undefined)
}));
jest.mock("../src/backup/backup-service", () => {
    const restoring = async () => {
        toolStarted?.();
        await new Promise(() => undefined);
    };
    return {
        ...jest.requireActual("../src/backup/backup-service"),
        preflight: jest.fn(async () => ({ compatible: true, toolMajor: 18, serverMajor: 18 })),
        readDumpObjects: jest.fn(async () => ({ schemas: ["public"], objects: [] })),
        findRestoreConflicts: jest.fn(async () => []),
        findCleanExtras: jest.fn(async () => []),
        ensureDatabaseExists: jest.fn(async () => true),
        restoreDump: jest.fn(restoring),
        restoreDumpReplacing: jest.fn(restoring)
    };
});
jest.mock("../src/backup/pg-tools", () => ({
    ...jest.requireActual("../src/backup/pg-tools"),
    findCorabaseSchemaMove: jest.fn(() => null),
    withCorabaseSchemaMove: jest.fn((objects: unknown) => objects)
}));
import { backupCommand, restoreCommand } from "../src/backup/backup-cli";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

describe("a backup or a restore that is stopped", () => {
    let dir: string;
    let killed: jest.SpyInstance;
    let said: string[];
    const env = { ...process.env };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-stopped-"));
        for (const tool of ["pg_dump", "pg_dumpall", "pg_restore", "psql"]) {
            fs.writeFileSync(path.join(dir, tool), "");
            process.env[`${tool.toUpperCase()}_PATH`] = path.join(dir, tool);
        }
        process.env.DATABASE_URL = "postgresql://app@127.0.0.1:1/app";
        process.env.CORABASE_INVOCATION_CWD = dir;
        said = [];
        killed = jest.spyOn(process, "kill").mockReturnValue(true);
        jest.spyOn(console, "log").mockImplementation(() => undefined);
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => { said.push(args.join(" ")); });
    });
    afterEach(() => {
        jest.restoreAllMocks();
        process.env = { ...env };
        fs.rmSync(dir, { recursive: true, force: true });
    });

    /** Start `command`, send `signal` once its tool runs, and return what was printed. */
    const stop = async (command: () => Promise<void>, signal: NodeJS.Signals = "SIGINT"): Promise<string> => {
        const started = new Promise<void>(resolve => { toolStarted = resolve; });
        const before = SIGNALS.map(each => process.listenerCount(each));
        await Promise.race([started, command().then(() => { throw new Error(`ended first: ${said.join("\n")}`); })]);
        process.emit(signal, signal);
        // The signal still ends the process, as it did, and is not caught again.
        expect(killed).toHaveBeenCalledWith(process.pid, signal);
        expect(SIGNALS.map(each => process.listenerCount(each))).toEqual(before);
        return said.join("\n");
    };

    it.each(SIGNALS)("a backup leaves nothing of its own on %s, and says that none was written", async (signal) => {
        const out = path.join(dir, "backups");
        fs.mkdirSync(out);
        // What another process is writing in the same folder.
        const other = `corabase-app-20260101T000000Z.dump.${process.pid + 1}-aaaaaaaa.partial`;
        fs.writeFileSync(path.join(out, other), "theirs");

        const text = await stop(() => backupCommand(["db", "backup", "--out", out]), signal);

        expect(text).toContain("Stopped. No backup was written.");
        expect(fs.readdirSync(out)).toEqual([other]);
    });

    it("a restore says what the database holds now", async () => {
        fs.writeFileSync(path.join(dir, "a.dump"), "dump");
        const restore = (...flags: string[]) => () => restoreCommand(["db", "restore", "a.dump", "--yes", ...flags]);

        expect(await stop(restore("--clean"))).toContain("so \"app\" holds what it held before.");

        said = [];
        const intoExisting = await stop(restore());
        expect(intoExisting).toContain("\"app\" may hold part of the backup: restore into it again with --clean.");
        expect(intoExisting).not.toContain("drop it");

        said = [];
        expect(await stop(restore("--create-db", "--target-db", "fresh"))).toContain("\"fresh\" may hold part of the backup: restore into it again with --clean, or drop it.");
    });
});
