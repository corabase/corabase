import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
/**
 * What local storage answers when the disk says no: a file that is there but
 * cannot be read is not a missing one (404).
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

describe("a key a file system cannot hold", () => {
    it("finds nothing under a longer one", async () => {
        const name = "a".repeat(300);
        expect((await app.request(`/api/storage/file/${name}`)).status).toBe(404);
        expect((await app.request(`/api/storage/metadata/${name}`)).status).toBe(404);
        expect((await app.request(`/api/storage/file/${name}`, { method: "DELETE" })).status).toBe(200);
        expect((await app.request(`/api/storage/list?prefix=${name}`)).status).toBe(200);
        expect(await controller.getObject(name)).toBeNull();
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
