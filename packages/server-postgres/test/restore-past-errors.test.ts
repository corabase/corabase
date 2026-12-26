/**
 * `cora db restore --create-db --continue-on-error` over a backup with errors.
 *
 * pg_restore goes past them and exits 1 at the end. That was reported as a
 * restore that stopped, and the new database was left to the administrator who
 * restored it, so the app's role could not start on it.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { restoreCommand } from "../src/backup/backup-cli";
import { restoreDump, setDatabaseOwner } from "../src/backup/backup-service";

jest.mock("execa", () => ({ execa: jest.fn() }));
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
jest.mock("../src/backup/backup-service", () => ({
    ...jest.requireActual("../src/backup/backup-service"),
    preflight: jest.fn(async () => ({ compatible: true, toolMajor: 18, serverMajor: 18 })),
    readDumpObjects: jest.fn(async () => ({ schemas: ["public"], tables: [], relations: [], routines: [], types: [], databaseOwner: "cora_app" })),
    findRestoreConflicts: jest.fn(async () => []),
    findCleanExtras: jest.fn(async () => []),
    ensureDatabaseExists: jest.fn(async () => true),
    setDatabaseOwner: jest.fn(async () => true),
    restoreDump: jest.fn(async () => { throw new Error("Command failed with exit code 1"); })
}));

describe("a restore into a new database that met errors", () => {
    let dir: string;
    let said: string;
    const env = { ...process.env };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-past-errors-"));
        fs.writeFileSync(path.join(dir, "a.dump"), "PGDMP");
        for (const tool of ["pg_dump", "pg_dumpall", "pg_restore", "psql"]) {
            fs.writeFileSync(path.join(dir, tool), "#!/bin/sh\n", { mode: 0o755 });
        }
        process.env.PATH = `${dir}:${env.PATH}`;
        process.env.DATABASE_URL = "postgresql://postgres:x@127.0.0.1:1/shop";
        said = "";
        for (const stream of ["log", "warn", "error"] as const) {
            jest.spyOn(console, stream).mockImplementation((...line: unknown[]) => { said += `${line.join(" ")}\n`; });
        }
        for (const stream of [process.stdout, process.stderr]) {
            jest.spyOn(stream, "write").mockImplementation((line) => { said += String(line); return true; });
        }
        jest.mocked(setDatabaseOwner).mockClear();
    });
    afterEach(() => {
        jest.restoreAllMocks();
        process.env = { ...env };
        process.exitCode = undefined;
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const restore = (...flags: string[]) =>
        restoreCommand(["db", "restore", path.join(dir, "a.dump"), "--create-db", "--target-db", "shop_new", "--yes", ...flags]);

    it("hands the database to the backup's owner, and says what it did, with --continue-on-error", async () => {
        await restore("--continue-on-error");
        expect(restoreDump).toHaveBeenCalled();
        expect(setDatabaseOwner).toHaveBeenCalledWith(expect.stringContaining("/shop_new"), "shop_new", "cora_app");
        expect(said).toContain("ended with the errors above");
        expect(said).not.toContain("stopped");
        expect(process.exitCode).toBe(1);
    });

    it("leaves a database it stopped half way as it is", async () => {
        await restore();
        expect(setDatabaseOwner).not.toHaveBeenCalled();
        expect(said).toContain("pg_restore stopped on the error above");
        expect(process.exitCode).toBe(1);
    });
});
