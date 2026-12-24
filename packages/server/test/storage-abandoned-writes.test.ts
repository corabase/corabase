import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
/**
 * What a server killed in the middle of an upload leaves beside the files of
 * local storage goes away, and nothing else does.
 */
import fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { LocalStorageController } from "../src/storage/LocalStorageController";

const HOUR = 3600;
let dir: string;
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), "corabase-abandoned-")); });
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }); });

async function leave(name: string, hoursAgo: number): Promise<string> {
    const file = path.join(dir, name);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, "half");
    const then = Date.now() / 1000 - hoursAgo * HOUR;
    await fsp.utimes(file, then, then);
    return name;
}
const there = async (name: string) => fsp.access(path.join(dir, name)).then(() => true, () => false);
const upload = (disk: LocalStorageController, key: string) => disk.putObject({ file: new File(["x"], "x"), key });
async function until(check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 100 && !await check(); i++) await new Promise(resolve => setTimeout(resolve, 10));
}

describe("half-written files of a killed server", () => {
    it("are removed in every folder by the next upload, when they are a day old", async () => {
        const old = [
            await leave(`default/a/b/.upload.${randomUUID()}.partial`, 25),
            await leave(`media/.upload.${randomUUID()}.partial`, 300),
            // As they were named before.
            await leave(`default/.photo.png.${randomUUID()}.partial`, 25)
        ];
        const kept = [
            // Another server may be writing it.
            await leave(`default/a/.upload.${randomUUID()}.partial`, 23),
            await leave("default/a/notes.partial", 300),
            await leave("default/.upload.not-ours.partial", 300),
            await leave("default/.hidden", 300),
            await leave(".tus-uploads/3f0c", 300)
        ];
        await upload(new LocalStorageController({ type: "local", basePath: dir }), "new.txt");
        await until(async () => !(await Promise.all(old.map(there))).includes(true));

        expect(await Promise.all(old.map(there))).toEqual([false, false, false]);
        expect(await Promise.all(kept.map(there))).toEqual(kept.map(() => true));
        expect(await there("default/new.txt")).toBe(true);
    });

    it("are looked for once a day, not at every upload", async () => {
        const disk = new LocalStorageController({ type: "local", basePath: dir });
        const first = await leave(`default/.upload.${randomUUID()}.partial`, 25);
        await upload(disk, "1.txt");
        await until(async () => !await there(first));
        expect(await there(first)).toBe(false);
        const second = await leave(`default/.upload.${randomUUID()}.partial`, 25);
        await upload(disk, "2.txt");
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(await there(second)).toBe(true);
    });
});
