import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
/**
 * On local storage an object is two files, its bytes and the metadata beside
 * them, and an upload replaces one after the other. Whoever reads in between,
 * or uploads the same key at once, gets the bytes and the type of one version.
 */
import * as fs from "node:fs";
import fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";

const KEY = "v.bin";
let dir: string;
let disk: LocalStorageController;
let app: Hono<HonoEnv>;
const at = (name = KEY) => path.join(dir, "default", name);
const put = (body: string, type: string, on = disk) => on.putObject({ file: new File([body], KEY, { type }), key: KEY });

beforeEach(async () => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "corabase-versions-"));
    disk = new LocalStorageController({ type: "local", basePath: dir });
    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/storage", createStorageRoutes({ controller: disk, requireAuth: false }));
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fsp.rm(dir, { recursive: true, force: true });
});

/** Stop the next upload between its two renames until `release` is called. */
function pauseBetweenRenames(): { reached: Promise<void>; release: () => void } {
    const rename = fs.promises.rename;
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let reach = () => {};
    const reached = new Promise<void>(resolve => { reach = resolve; });
    let paused = false;
    jest.spyOn(fs.promises, "rename").mockImplementation(async (from, to) => {
        if (!paused && String(to).endsWith(".metadata.json")) {
            paused = true;
            reach();
            await gate;
        }
        return rename(from, to);
    });
    return { reached, release };
}

/** Every way a file's bytes and type are read together. */
const readers: [string, () => Promise<{ body?: string; size: number; type: string }>][] = [
    ["a download", async () => {
        const res = await app.request(`/api/storage/file/${KEY}`);
        const body = await res.text();
        return { body, size: body.length, type: res.headers.get("content-type") ?? "" };
    }],
    ["statObject", async () => {
        const info = await disk.statObject(KEY);
        return { size: info?.size ?? -1, type: info?.contentType ?? "" };
    }],
    ["getObject", async () => {
        const file = await disk.getObject(KEY);
        return { body: await file?.text(), size: file?.size ?? -1, type: file?.type ?? "" };
    }],
    ["getObjectStream", async () => {
        const object = await disk.getObjectStream(KEY);
        return { body: await new Response(object?.stream).text(), size: object?.size ?? -1, type: object?.contentType ?? "" };
    }],
    ["getSignedUrl", async () => {
        const { metadata } = await disk.getSignedUrl(KEY);
        return { size: metadata?.size ?? -1, type: metadata?.contentType ?? "" };
    }],
    ["a listing", async () => {
        const [item] = (await disk.listObjects("")).items;
        return { size: item.size ?? -1, type: item.contentType ?? "" };
    }]
];

describe("an object read while it is being replaced", () => {
    it.each(readers)("is one version: %s", async (_name, read) => {
        // Of one length: the size alone does not tell them apart.
        await put("old", "text/plain");
        await new Promise(resolve => setTimeout(resolve, 10));
        const { reached, release } = pauseBetweenRenames();
        const upload = put("new", "image/png");
        await reached;
        setTimeout(release, 15);
        const seen = await read();
        await upload;
        expect(seen.type).toBe("image/png");
        expect(seen.body ?? "new").toBe("new");
    });

    it("has its type from the first moment it is there", async () => {
        const { reached, release } = pauseBetweenRenames();
        const upload = put("new", "image/png");
        await reached;
        setTimeout(release, 15);
        expect((await disk.statObject(KEY))?.contentType).toBe("image/png");
        await upload;
    });

    it("is the version whose bytes were opened when it changes between the bytes and the type", async () => {
        await put("old", "text/plain");
        const open = fsp.open;
        let swapped = false;
        jest.spyOn(fsp, "open").mockImplementation(async (...args) => {
            const file = await open(...args);
            if (!swapped) {
                swapped = true;
                await put("new", "image/png");
            }
            return file;
        });
        const res = await app.request(`/api/storage/file/${KEY}`);
        expect([await res.text(), res.headers.get("content-type")]).toEqual(["new", "image/png"]);
    });

    it("two uploads of one key at once leave one of them, whole", async () => {
        const { reached, release } = pauseBetweenRenames();
        const first = put("one", "text/plain");
        await reached;
        const second = put("two", "image/png");
        await new Promise(resolve => setTimeout(resolve, 20));
        release();
        await Promise.all([first, second]);
        const file = await disk.getObject(KEY);
        expect([await file?.text(), file?.type]).toEqual(["two", "image/png"]);
    });

    it("a delete does not take the metadata of an upload that follows it", async () => {
        await put("old", "text/plain");
        const unlink = fs.promises.unlink;
        let uploaded: Promise<unknown> | undefined;
        jest.spyOn(fs.promises, "unlink").mockImplementation(async (name) => {
            await unlink(name);
            if (String(name).endsWith(KEY)) {
                uploaded = put("new", "image/png");
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        });
        await disk.deleteObject(KEY);
        await uploaded;
        expect((await disk.statObject(KEY))?.contentType).toBe("image/png");
    });
});

describe("a file somebody put or changed in the folder by hand", () => {
    it("is read as it is, without waiting for metadata that will not come", async () => {
        await put("old", "text/plain");
        const edited = Date.now() / 1000 - 3600;
        await fsp.writeFile(at(), "edited");
        await fsp.utimes(at(), edited + 60, edited + 60);
        await fsp.writeFile(at("bare.txt"), "bare");
        const open = jest.spyOn(fsp, "open");
        const file = await disk.getObject(KEY);
        expect([await file?.text(), file?.type]).toEqual(["edited", "text/plain"]);
        expect((await disk.statObject("bare.txt"))?.contentType).toBe("application/octet-stream");
        expect(open.mock.calls.length).toBeLessThanOrEqual(20);
    });
});
