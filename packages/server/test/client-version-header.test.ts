import { describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { CLIENT_VERSION_HEADER } from "@corabase/types";

import { resolveCorsOptions, type CorabaseBootEnv } from "../src/boot/env";
import { requestLogger } from "../src/utils/request-logger";
import { logger } from "../src/utils/logger";

/**
 * `x-corabase-client: js/<version>` goes on every SDK request. A browser on
 * another origin asks first, in a preflight naming the header, so the runtime's
 * CORS must allow it, or every cross-origin request of a new SDK would fail.
 * The server reads and logs it, and never refuses a request for it.
 */
describe("the x-corabase-client header", () => {
    it("passes a cross-origin preflight on the runtime's CORS", async () => {
        for (const NODE_ENV of ["development", "production"]) {
            const app = new Hono();
            app.use("/*", cors(resolveCorsOptions({ NODE_ENV, CORS_ORIGINS: "https://app.example.com" } as CorabaseBootEnv)));
            app.get("/api/data/posts", c => c.json({ data: [] }));
            const origin = NODE_ENV === "production" ? "https://app.example.com" : "http://localhost:5173";
            const res = await app.request("/api/data/posts", {
                method: "OPTIONS",
                headers: {
                    Origin: origin,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": `authorization,content-type,${CLIENT_VERSION_HEADER}`
                }
            });
            expect(res.status).toBeLessThan(300);
            expect(res.headers.get("access-control-allow-origin")).toBe(origin);
            const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase();
            expect(allowed).toContain(CLIENT_VERSION_HEADER);
        }
    });

    it("is logged with the request, and changes nothing about the answer", async () => {
        const seen: Array<Record<string, unknown> | undefined> = [];
        const record = (_message: string, data?: Record<string, unknown>) => { seen.push(data); };
        const spies = [
            jest.spyOn(logger, "debug").mockImplementation(record),
            jest.spyOn(logger, "info").mockImplementation(record),
            jest.spyOn(logger, "warn").mockImplementation(record)
        ];
        try {
            const app = new Hono();
            app.use("/*", requestLogger());
            app.get("/api/x", c => c.json({ ok: true }));
            const res = await app.request("/api/x", { headers: { [CLIENT_VERSION_HEADER]: "js/0.43.0" } });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ ok: true });
            const bare = await app.request("/api/x");
            expect(bare.status).toBe(200);
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
        expect(seen.map(data => data?.client)).toEqual(["js/0.43.0", undefined]);
    });
});
