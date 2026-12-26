/**
 * A backup to object storage leaves nothing in the temp directory.
 *
 * The dump is written to a directory of its own there and uploaded from it.
 * Only the files were deleted afterwards, so every scheduled run left an empty
 * directory; a run that was killed left the directory with the dump in it,
 * every row of the database, and no later run removed it.
 */
import fs from "fs";
import os from "os";
import path from "path";
import type { CronJobContext } from "@corabase/types";

/** Runs in place of each tool, by name. */
const mockTool = jest.fn<Promise<void>, [tool: string]>();
jest.mock("execa", () => ({
    execa: jest.fn(async (bin: string, args: string[]) => {
        const target = args.find(arg => arg.startsWith("--file="))?.slice("--file=".length);
        if (target) jest.requireActual<typeof import("fs")>("fs").writeFileSync(target, "dump bytes");
        await mockTool(jest.requireActual<typeof import("path")>("path").basename(bin));
        return { stdout: "", stderr: "" };
    })
}));
import { corabase, LocalStorageController } from "@corabase/server";
import { createBackupCron } from "../src/backup/backup-cron";

const HOUR = 60 * 60_000;
const TOOLS = ["pg_dump", "pg_dumpall", "pg_restore"];

describe("a scheduled backup to object storage", () => {
    let dir: string;
    let tmp: string;
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
        mockTool.mockReset().mockResolvedValue();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-temp-dir-"));
        tmp = path.join(dir, "tmp");
        fs.mkdirSync(tmp);
        // Not `TMPDIR`: jest's `process.env` is a copy, which `os` does not read.
        jest.spyOn(os, "tmpdir").mockReturnValue(tmp);
        const env: Record<string, string> = {};
        for (const tool of TOOLS) {
            fs.writeFileSync(path.join(dir, tool), "");
            env[`${tool.toUpperCase()}_PATH`] = path.join(dir, tool);
        }
        for (const [name, value] of Object.entries(env)) {
            saved[name] = process.env[name];
            process.env[name] = value;
        }
    });
    afterEach(() => {
        jest.restoreAllMocks();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function backup(upload: () => Promise<void> = async () => undefined) {
        const storage = new LocalStorageController({ type: "local", basePath: path.join(dir, "bucket") });
        const uploaded: string[] = [];
        jest.spyOn(storage, "putObject").mockImplementation(async ({ key }) => {
            await upload();
            uploaded.push(path.extname(key));
            return { key, bucket: "b", storageUrl: `s3://b/${key}` };
        });
        const job = createBackupCron({
            schedule: "0 3 * * *",
            connectionString: "postgresql://app@127.0.0.1:1/app",
            destination: { kind: "s3", bucket: "b", prefix: "" },
            storage
        });
        const context: CronJobContext = {
            jobId: "backup",
            scheduledAt: new Date(),
            log: () => undefined,
            signal: new AbortController().signal,
            corabase
        };
        return { uploaded, run: async () => job.handler(context) };
    }

    it("removes the directory it dumped into", async () => {
        const { run, uploaded } = backup();
        await run();
        expect(uploaded).toEqual([".sql", ".dump"]);
        expect(fs.readdirSync(tmp)).toEqual([]);
    });

    it("removes it when the upload fails", async () => {
        const { run } = backup(async () => { throw new Error("connection reset"); });
        await expect(run()).rejects.toThrow("connection reset");
        expect(fs.readdirSync(tmp)).toEqual([]);
    });

    it.each(TOOLS)("removes it when %s fails", async (failing) => {
        mockTool.mockImplementation(async (tool) => {
            if (tool === failing) throw new Error(`${tool} exited with code 1`);
        });
        await expect(backup().run()).rejects.toThrow(/exited with code 1/);
        expect(fs.readdirSync(tmp)).toEqual([]);
    });

    it("removes what a killed run left, and nothing that may be in use or is someone else's", async () => {
        const leave = (name: string, files: string[], age: number) => {
            const at = new Date(Date.now() - age);
            fs.mkdirSync(path.join(tmp, name));
            for (const file of files) {
                fs.writeFileSync(path.join(tmp, name, file), "rows");
                fs.utimesSync(path.join(tmp, name, file), at, at);
            }
            fs.utimesSync(path.join(tmp, name), at, at);
        };
        const stamp = "corabase-app-20260101T000000Z";
        leave("corabase-backup-Dump01", [`${stamp}.dump.7-0123abcd.partial`], 13 * HOUR);
        leave("corabase-backup-Upload", [`${stamp}.dump`, `${stamp}.globals.sql`], 13 * HOUR);
        leave("corabase-backup-Empty1", [], 13 * HOUR);
        const kept = {
            // Its dump may still be on its way up.
            "corabase-backup-Live01": () => leave("corabase-backup-Live01", [`${stamp}.dump`], 11 * HOUR),
            // Not a name or a content this writes.
            "corabase-backup-Notes1": () => leave("corabase-backup-Notes1", [`${stamp}.dump`, "notes.txt"], 90 * 24 * HOUR),
            "corabase-backup-of-march": () => leave("corabase-backup-of-march", [`${stamp}.dump`], 90 * 24 * HOUR)
        };
        for (const make of Object.values(kept)) make();

        await backup().run();

        expect(fs.readdirSync(tmp).sort()).toEqual(Object.keys(kept).sort());
        expect(fs.readdirSync(path.join(tmp, "corabase-backup-Notes1"))).toHaveLength(2);
    });
});
