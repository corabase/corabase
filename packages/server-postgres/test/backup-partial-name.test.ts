/**
 * A backup has a backup's name only once it is one.
 *
 * `createDump` wrote straight to `corabase-<db>-<stamp>.dump`. A process killed
 * while `pg_dump` ran left a truncated file under that name, which
 * `cora db backups list` listed and retention, which ranks by name and never
 * opens a file, kept while it deleted a good older backup.
 */
import fs from "fs";
import os from "os";
import path from "path";

/** Runs in place of each tool, with the `--file=` it was given. */
const mockTool = jest.fn<Promise<void>, [tool: string, target: string | undefined]>();
jest.mock("execa", () => ({
    execa: jest.fn(async (bin: string, args: string[]) => {
        const target = args.find(arg => arg.startsWith("--file="))?.slice("--file=".length);
        if (target) jest.requireActual<typeof import("fs")>("fs").writeFileSync(target, "dump bytes");
        await mockTool(jest.requireActual<typeof import("path")>("path").basename(bin), target);
        return { stdout: "", stderr: "" };
    })
}));
import { createDump, listBackups, pruneBackups } from "../src/backup/backup-service";

const HOUR = 60 * 60_000;

describe("a backup being written", () => {
    let dir: string;
    let out: string;
    let env: Record<string, string>;

    beforeEach(() => {
        mockTool.mockReset().mockResolvedValue();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-partial-"));
        out = path.join(dir, "backups");
        fs.mkdirSync(out);
        env = {};
        for (const tool of ["pg_dump", "pg_dumpall", "pg_restore"]) {
            fs.writeFileSync(path.join(dir, tool), "");
            env[`${tool.toUpperCase()}_PATH`] = path.join(dir, tool);
        }
    });
    afterEach(() => {
        jest.useRealTimers();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const dump = (fileName?: string) =>
        createDump({ connectionString: "postgresql://app@127.0.0.1:1/app", dbName: "app", outDir: out, fileName, env });
    const listed = async () => (await listBackups({ kind: "local", path: out })).map(b => path.basename(b.key));

    it("is not listed, nor counted by retention, until the dump, the sidecar and the check are done", async () => {
        const good = "corabase-app-20260101T000000Z.dump";
        fs.writeFileSync(path.join(out, good), "a good backup");
        const during: Record<string, string[]> = {};
        mockTool.mockImplementation(async (tool) => {
            // What another process, or the next one after a kill, sees now.
            during[tool] = await listed();
            await pruneBackups({ kind: "local", path: out }, { retentionDays: 7, keepMinimum: 1, database: "app" });
        });

        const result = await dump();

        expect(during).toEqual({ pg_dump: [good], pg_dumpall: [good], pg_restore: [good] });
        expect((await listed()).sort()).toEqual([good, result.fileName].sort());
        expect(fs.readdirSync(out).sort()).toEqual([
            good, result.fileName, path.basename(result.globalsFile ?? "")
        ].sort());
    });

    it.each(["pg_dump", "pg_dumpall", "pg_restore"])("leaves nothing when %s fails, and an existing file of that name alone", async (failing) => {
        fs.writeFileSync(path.join(out, "named.dump"), "yesterday's");
        mockTool.mockImplementation(async (tool) => {
            if (tool === failing) throw new Error(`${tool} exited with code 1`);
        });

        await expect(dump("named.dump")).rejects.toThrow(/exited with code 1/);

        expect(fs.readdirSync(out)).toEqual(["named.dump"]);
        expect(fs.readFileSync(path.join(out, "named.dump"), "utf8")).toBe("yesterday's");
    });

    // The tool's own line ("No space left on device") is on the terminal by then.
    // Under it came the whole pg_dump command line, and nothing on the backup.
    it.each(["pg_dump", "pg_dumpall"])("says that no backup was written when %s fails on a terminal", async (failing) => {
        const failWith = (error: Error) => mockTool.mockImplementation(async (tool) => {
            if (tool === failing) throw error;
        });
        const onTerminal = () => createDump({
            connectionString: "postgresql://app@127.0.0.1:1/app", dbName: "app", outDir: out, env, inheritStdio: true
        });

        failWith(Object.assign(new Error(`Command failed with exit code 1: ${failing} --file=x`), { exitCode: 1 }));
        await expect(onTerminal()).rejects.toThrow(`${failing} stopped on the error above. No backup was written.`);

        // Never started, or killed: it printed nothing, so there is no error above.
        failWith(new Error(`spawn ${failing} EACCES`));
        await expect(onTerminal()).rejects.toThrow(`spawn ${failing} EACCES`);
    });

    it("removes what a killed run left, and nothing a live one is writing or anyone else's", async () => {
        const write = (name: string, age: number) => {
            fs.writeFileSync(path.join(out, name), "half");
            const at = new Date(Date.now() - age);
            fs.utimesSync(path.join(out, name), at, at);
        };
        const live = "corabase-app-20260102T000000Z.dump.7-aaaaaaaa.partial";
        write("corabase-app-20260101T000000Z.dump.7-0123abcd.partial", 2 * HOUR);
        write("corabase-app-20260101T000000Z.globals.sql.7-0123abcd.partial", 2 * HOUR);
        write(live, HOUR / 2);
        write("video.mp4.partial", 90 * 24 * HOUR);

        const result = await dump();

        expect(fs.readdirSync(out).sort()).toEqual([
            live, "video.mp4.partial", result.fileName, path.basename(result.globalsFile ?? "")
        ].sort());
    });

    it("keeps its partial file fresh while pg_dump writes nothing", async () => {
        jest.useFakeTimers({ doNotFake: [
            "Date", "hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout"
        ] });
        let mtime = 0;
        mockTool.mockImplementation(async (tool, target) => {
            if (tool !== "pg_dump" || !target) return;
            const old = new Date(Date.now() - 2 * HOUR);
            fs.utimesSync(target, old, old);
            jest.advanceTimersByTime(60_000);
            for (let i = 0; i < 100 && mtime < Date.now() - HOUR; i++) {
                await new Promise(resolve => setTimeout(resolve, 10));
                mtime = fs.statSync(target).mtimeMs;
            }
        });

        await dump();

        expect(mtime).toBeGreaterThan(Date.now() - HOUR);
        expect(jest.getTimerCount()).toBe(0);
    });
});
