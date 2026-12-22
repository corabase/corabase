import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
/**
 * What local storage answers when the disk says no: a key a file system cannot
 * hold is the caller's to change (400), and a file that is there but cannot be
 * read is not a missing one (404).
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Hono } from "hono";
import { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";
import { configureJwt } from "../src/auth/jwt";

let root: string;
let controller: LocalStorageController;
let app: Hono<HonoEnv>;

beforeEach(() => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-local-errors-"));
    controller = new LocalStorageController({ type: "local", basePath: root });
    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/storage", createStorageRoutes({ controller, requireAuth: false }));
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const upload = (key: string) => {
    const form = new FormData();
    form.append("file", new File(["x"], "n", { type: "text/plain" }));
    form.append("key", key);
    return app.request("/api/storage/upload", { method: "POST", body: form });
};
const createFolder = (folder: string) => app.request("/api/storage/folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: folder })
});
const refused = async (res: Response) => {
    expect(await res.json()).toMatchObject({ error: { code: "INVALID_STORAGE_KEY" } });
    expect(res.status).toBe(400);
};
const files = () => fs.readdirSync(path.join(root, "default"), { recursive: true, encoding: "utf-8" }).sort();

describe("a key a file system cannot hold", () => {
    it("stores a name as long as its metadata file leaves room for", async () => {
        const name = `${"a".repeat(237)}.pdf`;
        expect((await upload(`docs/${name}`)).status).toBe(201);
        const res = await app.request(`/api/storage/file/docs/${name}`);
        expect([res.status, await res.text()]).toEqual([200, "x"]);
    });

    it("refuses a longer one, and leaves nothing behind", async () => {
        await upload("docs/a.txt");
        const before = files();
        for (const length of [242, 255, 300]) await refused(await upload(`docs/${"a".repeat(length)}`));
        await refused(await upload(`${"a".repeat(300)}/a.txt`));
        await refused(await createFolder("a".repeat(300)));
        expect(files()).toEqual(before);
    });

    it("finds nothing under a longer one", async () => {
        const name = "a".repeat(300);
        expect((await app.request(`/api/storage/file/${name}`)).status).toBe(404);
        expect((await app.request(`/api/storage/metadata/${name}`)).status).toBe(404);
        expect((await app.request(`/api/storage/file/${name}`, { method: "DELETE" })).status).toBe(200);
        expect((await app.request(`/api/storage/list?prefix=${name}`)).status).toBe(200);
        expect(await controller.getObject(name)).toBeNull();
    });

    it("refuses a file where a folder is, and a folder or a file under a file", async () => {
        await upload("docs/a.txt");
        const before = files();
        await refused(await upload("docs"));
        await refused(await upload("docs/a.txt/b.txt"));
        await refused(await upload("docs/a.txt/b/c.txt"));
        await refused(await createFolder("docs/a.txt"));
        await refused(await createFolder("docs/a.txt/b"));
        expect(files()).toEqual(before);
    });
});

describe("a file that is there and cannot be read", () => {
    // A link to itself: every read of it fails, for root too, and not with "no such file".
    beforeEach(() => {
        fs.mkdirSync(path.join(root, "default"), { recursive: true });
        fs.symlinkSync("loop.txt", path.join(root, "default", "loop.txt"));
    });

    it("is an error, not a missing file", async () => {
        for (const read of [
            () => controller.getObject("loop.txt"),
            () => controller.statObject("loop.txt"),
            () => controller.getObjectStream("loop.txt"),
            () => controller.getSignedUrl("loop.txt")
        ]) await expect(read()).rejects.toMatchObject({ code: "ELOOP" });
    });

    it("is not a 404 over HTTP", async () => {
        for (const url of ["/api/storage/file/loop.txt", "/api/storage/metadata/loop.txt"]) {
            // Jest runs the app in a realm of its own, where a file system
            // error is no `Error` and Hono rethrows it instead of answering 500.
            const answer = await Promise.resolve(app.request(url)).then(res => res.status, (error: { code?: string }) => error.code);
            expect([url, answer]).toEqual([url, "ELOOP"]);
        }
    });

    it("is not reported as deleted", async () => {
        await expect(controller.deleteObject("loop.txt")).rejects.toMatchObject({ code: "ELOOP" });
    });

    it("still finds nothing where nothing, or a folder, is", async () => {
        await controller.putObject({ file: new File(["x"], "a"), key: "docs/a.txt" });
        for (const key of ["none.txt", "none/none.txt", "docs/a.txt/none", "docs"]) {
            expect(await controller.getObject(key)).toBeNull();
            expect(await controller.statObject(key)).toBeNull();
            expect((await controller.getSignedUrl(key)).fileNotFound).toBe(true);
        }
    });
});
