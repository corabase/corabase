import { beforeEach, describe, expect, it } from "@jest/globals";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { addLog, logBuffer, logMiddleware } from "../src/api/logs-routes";

/**
 * The Logs Explorer's ring keeps the last 10,000 entries of a process, and
 * anyone who can send a request writes one. What an entry holds has to be
 * bounded by the server, not by the longest URL it accepts (64 KB).
 */
function app(): Hono<HonoEnv> {
    const hono = new Hono<HonoEnv>();
    hono.use("/api/*", logMiddleware());
    hono.get("/api/refused", (c) => {
        c.set("errorSummary", { code: "INVALID_FILTER", message: `Unknown column "${c.req.query("q")}"` });
        return c.text("", 400);
    });
    hono.get("/api/a-table-with-a-long-name/:id", (c) => {
        c.set("collection", c.req.path.split("/")[2]);
        return c.text("ok");
    });
    return hono;
}

function heapAfterCollection(): number {
    setFlagsFromString("--expose_gc");
    const collect: () => void = runInNewContext("gc");
    collect();
    collect();
    return process.memoryUsage().heapUsed;
}

const latest = () => logBuffer.getLatest(1)[0];

describe("the log ring", () => {
    beforeEach(() => {
        // The ring is a module singleton without a reset.
        Reflect.set(logBuffer, "buffer", []);
    });

    it("does not keep the URL a path was cut from", async () => {
        const server = app();
        const send = async (requests: number) => {
            for (let i = 0; i < requests; i++) await server.request(`/api/a-table-with-a-long-name/${i}?q=${i}${"x".repeat(50_000)}`);
        };
        await send(20);
        const before = heapAfterCollection();
        await send(500);
        const grown = heapAfterCollection() - before;

        expect(logBuffer.getLatest(1000)).toHaveLength(520);
        // 500 URLs of 50 KB are 25 MB.
        expect(grown).toBeLessThan(5_000_000);
        expect(latest().message).toMatch(/^GET \/api\/a-table-with-a-long-name\/499 200 \d+ms$/);
        expect(latest().metadata).toMatchObject({ collection: "a-table-with-a-long-name" });
    });

    it("cuts a long path and a long reason", async () => {
        await app().request(`/api/${"p".repeat(50_000)}`);
        const path = latest().metadata?.path;
        expect(path).toBe(`/api/${"p".repeat(995)}…`);

        await app().request(`/api/refused?q=${"r".repeat(50_000)}`);
        expect(latest().metadata).toMatchObject({ path: "/api/refused", errorCode: "INVALID_FILTER" });
        expect(String(latest().metadata?.errorMessage)).toHaveLength(1_001);
        expect(latest().message.length).toBeLessThan(1_100);
    });

    it("cuts a logged line, and keeps an ordinary one as it is", () => {
        const metadata = { component: "http", attempts: 3, error: { message: "refused", stack: "at x\n".repeat(200) }, note: "é ✓ 😀" };
        addLog("error", "api", "it failed", metadata);
        expect(latest()).toMatchObject({ message: "it failed", metadata });

        addLog("error", "api", "m".repeat(50_000), { component: "http", note: "n".repeat(50_000) });
        expect(latest().message).toHaveLength(16_001);

        addLog("warn", "api", "sent", { component: "http", body: { text: "b".repeat(50_000) }, attempts: 3 });
        expect(latest().metadata?.component).toBe("http");
        expect(JSON.stringify(latest().metadata).length).toBeLessThan(17_000);
    });
});
