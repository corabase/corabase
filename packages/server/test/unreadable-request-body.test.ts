/** @jest-environment node */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
/**
 * A request body that cannot be read is not the server's fault.
 *
 * A form that is no form, and an upload whose sender closed the tab halfway,
 * were both answered 500 and logged as an unhandled error with a stack: every
 * upload a visitor gave up on counted as a server failure.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";
import { logger } from "../src/utils/logger";

let dir: string;
const app = new Hono<HonoEnv>();
const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);

beforeAll(async () => {
    configureJwt({ secret: "test-secret-key-for-jwt-testing-1234567890" });
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "corabase-unreadable-body-"));
    app.onError(errorHandler);
    // Jest gives a test its own `Error`, and Hono hands `onError` nothing but
    // those: what `undici` throws is passed on as this realm's, words and all.
    app.use("*", async (_c, next) => {
        try {
            await next();
        } catch (thrown: unknown) {
            throw String(thrown).startsWith("TypeError: ") ? new TypeError(String(thrown).slice("TypeError: ".length)) : thrown;
        }
    });
    app.route("/api/storage", createStorageRoutes({ controller: new LocalStorageController({ type: "local", basePath: dir }), requireAuth: false }));
    app.post("/json", async c => c.json(await c.req.json()));
    app.post("/upstream", () => { throw aborted(); });
});
afterAll(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true });
    error.mockRestore();
});

const post = (route: string, type: string, body: string) =>
    app.request(route, { method: "POST", headers: { "Content-Type": type }, body });

/** What Node's HTTP server raises for a body whose connection closed, and for an answer of another server cut short. */
const aborted = () => Object.assign(new Error("aborted"), { code: "ECONNRESET" });

describe("a body that cannot be read", () => {
    it.each([
        ["nothing of a form in it", "multipart/form-data; boundary=x", "--x\r\nnonsense"],
        ["no boundary named", "multipart/form-data", "--x\r\nnonsense"],
        ["cut short", "multipart/form-data; boundary=x", "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\nhal"]
    ])("a form with %s is the caller's 400", async (_name, type, body) => {
        error.mockClear();
        const response = await post("/api/storage/upload", type, body);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST", message: expect.stringContaining("form") } });
        expect(error).not.toHaveBeenCalled();
    });

    it.each([
        ["/api/storage/upload", "multipart/form-data; boundary=x", "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\nhal"],
        ["/json", "application/json", "{\"a\":"]
    ])("a sender who leaves halfway is no server error (%s)", async (route, type, start) => {
        error.mockClear();
        const connection = new AbortController();
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (!sent) {
                    sent = true;
                    controller.enqueue(new TextEncoder().encode(start));
                    return;
                }
                connection.abort(aborted());
                controller.error(aborted());
            }
        });
        const init: RequestInit & { duplex: "half" } = { method: "POST", headers: { "Content-Type": type }, body, signal: connection.signal, duplex: "half" };
        const response = await app.request(route, init);
        expect(response.status).toBe(499);
        expect(await response.json()).toMatchObject({ error: { code: "CLIENT_CLOSED_REQUEST" } });
        expect(error).not.toHaveBeenCalled();
    });

    it("an answer cut on the server's own side is still its fault", async () => {
        expect((await post("/upstream", "application/json", "{}")).status).toBe(500);
    });
});
