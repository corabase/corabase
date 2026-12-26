import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
/**
 * A download that is resumed after the file was replaced starts again.
 *
 * A client that lost its connection asks for the rest with `Range` and names
 * the version it holds the start of in `If-Range`. The header was ignored, so
 * the end of the new file was sent as a `206` and joined to the start of the
 * old one: a corrupt file, and nothing on either side to notice it.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";
import type { StorageController } from "../src/storage/types";

const OLD = "old-0123456789";
const NEW = "new-abc";

let dir: string;
let disk: LocalStorageController;

/** Objects in memory, read whole (`getObject`) or as streams with a `statObject`. */
function memoryController(streamed: boolean) {
    let object = { body: OLD, lastModified: 1_700_000_000_000 };
    const whole = () => new File([object.body], "clip.bin", { type: "video/mp4", lastModified: object.lastModified });
    const info = () => ({ size: object.body.length, contentType: "video/mp4", lastModified: object.lastModified });
    const controller: StorageController = {
        putObject: async () => { throw new Error("not used"); },
        getSignedUrl: async () => ({ url: null }),
        deleteObject: async () => undefined,
        listObjects: async () => ({ items: [], prefixes: [] }),
        getType: () => "memory",
        getObject: async () => whole(),
        ...(streamed ? {
            statObject: async () => info(),
            getObjectStream: async (_key: string, options?: { range?: { start: number; end: number } }) => ({
                ...info(),
                stream: (options?.range ? whole().slice(options.range.start, options.range.end + 1) : whole()).stream(),
                ...(options?.range ? { range: options.range } : {})
            })
        } : {})
    };
    return { controller, replace: async () => { object = { body: NEW, lastModified: 1_700_000_060_000 }; } };
}

async function localController() {
    const write = (body: string) => disk.putObject({ file: new File([body], "clip.bin", { type: "video/mp4" }), key: "clip.bin" });
    await write(OLD);
    // A minute ago, so that the two versions differ in their dates too.
    const before = new Date(Date.now() - 60_000);
    await fs.promises.utimes(path.join(dir, "default", "clip.bin"), before, before);
    return { controller: disk, replace: async () => { await write(NEW); } };
}

beforeEach(async () => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "corabase-if-range-"));
    disk = new LocalStorageController({ type: "local", basePath: dir });
});
afterEach(() => fs.promises.rm(dir, { recursive: true, force: true }));

describe.each([
    ["the local disk", localController],
    ["a store read as streams", async () => memoryController(true)],
    ["a store read whole", async () => memoryController(false)]
])("If-Range on %s", (_name, open) => {
    async function setUp() {
        const { controller, replace } = await open();
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.route("/api/storage", createStorageRoutes({ controller, requireAuth: false }));
        const get = async (headers: Record<string, string> = {}, method = "GET") => {
            const response = await app.request("/api/storage/file/clip.bin", { method, headers });
            return { status: response.status, body: await response.text(), headers: response.headers };
        };
        const first = await get();
        return { get, replace, etag: first.headers.get("etag") ?? "", date: first.headers.get("last-modified") ?? "" };
    }

    it.each(["etag", "date"] as const)("sends the rest while the file is the one the %s names", async kind => {
        const { get, [kind]: held } = await setUp();
        expect(await get({ Range: "bytes=4-", "If-Range": held })).toMatchObject({ status: 206, body: OLD.slice(4) });
    });

    it.each(["etag", "date"] as const)("sends the new file whole when it was replaced (%s)", async kind => {
        const { get, replace, [kind]: held } = await setUp();
        await replace();
        // `bytes=10-` is past the end of the new, shorter file: still a 200, not a 416.
        for (const Range of ["bytes=4-", "bytes=10-"]) {
            const answer = await get({ Range, "If-Range": held });
            expect(answer).toMatchObject({ status: 200, body: NEW });
            expect(answer.headers.get("content-range")).toBeNull();
            expect((await get({ Range, "If-Range": held }, "HEAD")).status).toBe(200);
        }
    });

    it("sends the file whole for a validator that names no version", async () => {
        const { get } = await setUp();
        expect(await get({ Range: "bytes=4-", "If-Range": "yesterday" })).toMatchObject({ status: 200, body: OLD });
    });
});
