import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
/**
 * A file replaced while it is being downloaded is served as it was.
 *
 * The route described the file, and opened it only when the first bytes were
 * asked for. An upload in between left the length and the type of the old
 * version on the bytes of the new one: a picture cut off at the old one's
 * size, sent as whole and cached.
 */
import * as fs from "node:fs";
import fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";

const OLD = "a".repeat(200_000);
const NEW = "b".repeat(90_000);

let dir: string;
let disk: LocalStorageController;
let app: Hono<HonoEnv>;
const write = (body: string) => disk.putObject({ file: new File([body], "r.txt", { type: "text/plain" }), key: "r.txt" });
const get = (headers: Record<string, string> = {}, method = "GET", key = "r.txt") =>
    app.request(`/api/storage/file/${key}`, { method, headers });

beforeEach(async () => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "corabase-replaced-"));
    disk = new LocalStorageController({ type: "local", basePath: dir });
    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/storage", createStorageRoutes({ controller: disk, requireAuth: false }));
    await write(OLD);
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fsp.rm(dir, { recursive: true, force: true });
});

describe("a file replaced or deleted during its download", () => {
    it.each([
        ["whole", {}, OLD],
        ["in part", { Range: "bytes=150000-" }, OLD.slice(150_000)]
    ])("is sent as it was described, %s", async (_name, headers, expected) => {
        const replaced = await get(headers);
        await write(NEW);
        const body = await replaced.text();
        expect(Number(replaced.headers.get("content-length"))).toBe(body.length);
        expect(body === expected).toBe(true);

        await write(OLD);
        const deleted = await get(headers);
        await disk.deleteObject("r.txt");
        expect((await deleted.text()) === expected).toBe(true);
    });

    it("holds no file open once the answer is over, however it ends", async () => {
        const opened: fs.promises.FileHandle[] = [];
        const open = fsp.open;
        jest.spyOn(fsp, "open").mockImplementation(async (...args) => {
            const file = await open(...args);
            opened.push(file);
            return file;
        });
        const etag = (await get({}, "HEAD")).headers.get("etag") ?? "";
        await (await get()).text();
        await get({ "If-None-Match": etag });
        await get({ Range: "bytes=900000-" });
        await get({}, "GET", "");
        await fsp.mkdir(path.join(dir, "default", "folder"));
        expect((await get({}, "GET", "folder")).status).toBe(404);
        // A reader that leaves: before the first byte, and after some.
        await (await get()).body?.cancel();
        const reader = (await get()).body?.getReader();
        await reader?.read();
        await reader?.cancel();

        expect(opened.length).toBeGreaterThanOrEqual(6);
        expect(opened.filter(file => file.fd !== -1)).toEqual([]);
    });

    it("closes the file of an answer nobody read, and does not leave that to garbage collection", async () => {
        let closed = 0;
        const open = fsp.open;
        const opening = jest.spyOn(fsp, "open").mockImplementation(async (...args) => {
            const file = await open(...args);
            const close = file.close;
            file.close = () => {
                closed++;
                return close.call(file);
            };
            return file;
        });

        // An in-process caller that only wanted the status.
        for (let i = 0; i < 20; i++) expect((await get()).status).toBe(200);
        expect(closed).toBe(0);
        // The spy keeps every handle it returned.
        opening.mockClear();

        setFlagsFromString("--expose_gc");
        const collect: () => void = runInNewContext("gc");
        for (let i = 0; i < 50 && closed < 19; i++) {
            collect();
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        // The last one may still be on the stack.
        expect(closed).toBeGreaterThanOrEqual(19);
    });
});
