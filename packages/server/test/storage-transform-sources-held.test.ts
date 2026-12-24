import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
/**
 * Images waiting to be transformed are not read before their turn.
 *
 * The queue bounds how many are decoded at once, and every request read its
 * whole source before it joined: a page of fifty originals held all fifty in
 * memory, and one refused at capacity had read its file for nothing.
 */
import fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Hono } from "hono";
import sharp from "sharp";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";

const IMAGES = 60;
let dir: string;
let app: Hono<HonoEnv>;

beforeEach(async () => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), "corabase-held-"));
    const disk = new LocalStorageController({ type: "local", basePath: dir });
    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/storage", createStorageRoutes({ controller: disk, requireAuth: false }));
    const image = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#884422" } }).png().toBuffer();
    for (let i = 0; i < IMAGES; i++) await disk.putObject({ file: new File([new Uint8Array(image)], "i.png", { type: "image/png" }), key: `i${i}.png` });
});
afterEach(async () => {
    jest.restoreAllMocks();
    await fsp.rm(dir, { recursive: true, force: true });
});

describe("many images transformed at once", () => {
    it("reads a few sources ahead of the first answer, not all of them, and answers every request", async () => {
        let read = 0;
        const readFile = fsp.readFile;
        jest.spyOn(fsp, "readFile").mockImplementation((file, options) => {
            if (String(file).endsWith(".png")) read++;
            return readFile(file, options);
        });
        let atFirstAnswer: number | undefined;
        const statuses = await Promise.all(Array.from({ length: IMAGES }, async (_, i) => {
            const res = await app.request(`/api/storage/file/i${i}.png?width=50`);
            atFirstAnswer ??= read;
            return res.status;
        }));
        expect(statuses).toEqual(Array.from({ length: IMAGES }, () => 200));
        expect(read).toBe(IMAGES);
        expect(atFirstAnswer).toBeLessThan(IMAGES / 2);
    });
});
