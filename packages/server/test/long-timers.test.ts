/**
 * A duration longer than a timer can hold is waited out, not run at once.
 *
 * Node keeps a timer's delay in a 32-bit integer and sets any longer one — over
 * 24.8 days — to 1 ms. A 30-day rate-limit window swept its store a thousand
 * times a second, and a timeout set high to mean "practically never" ended the
 * request, the job or the delivery the moment it began.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { MemoryRateLimitStore } from "../src/auth/rate-limit-store";
import { createSqlRateLimitStore } from "../src/auth/sql-rate-limit-store";
import { createHttpCaptchaVerifier } from "../src/auth/captcha";
import { createFunctionsRequestTimeout } from "../src/functions/request-timeout";
import { createJobQueue, type JobStore } from "../src/jobs";
import { errorHandler } from "../src/api/errors";
import { fakeDataDriver } from "./helpers/server-b-fakes";
import { patiently } from "./helpers/patiently";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const MONTH = 30 * 24 * 60 * 60 * 1000;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe("rate-limit stores with a 30-day window", () => {
    it("the memory store does not sweep over and over", async () => {
        const now = jest.fn(Date.now);
        const store = new MemoryRateLimitStore(MONTH, now);
        await store.hit("k", MONTH, 5);
        now.mockClear();
        await pause(60);
        store.dispose();
        expect(now).not.toHaveBeenCalled();
    });

    it("the SQL store does not either", async () => {
        const statements: string[] = [];
        const store = createSqlRateLimitStore(fakeDataDriver({
            admin: { executeSql: async (sql: string) => { statements.push(sql); return []; } }
        }), { sweepMs: MONTH });
        await store?.hit("k", MONTH, 5);
        await pause(60);
        store?.dispose?.();
        expect(statements.filter(sql => /^DELETE/.test(sql))).toEqual([]);
    });
});

it("a function's request timeout of 30 days does not answer 504 at once", async () => {
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/*", createFunctionsRequestTimeout(MONTH));
    app.get("/", async (c) => { await pause(40); return c.text("done"); });
    expect((await app.request("/")).status).toBe(200);
});

it("a captcha check with a 30-day timeout is not aborted at once", async () => {
    const verify = createHttpCaptchaVerifier({
        provider: "turnstile",
        secret: "s",
        timeoutMs: MONTH,
        fetchImpl: async (_url, init) => {
            await pause(40);
            init?.signal?.throwIfAborted();
            return new Response(JSON.stringify({ success: true }), { headers: { "content-type": "application/json" } });
        }
    });
    expect((await verify({ token: "t" })).success).toBe(true);
});

describe("the job queue", () => {
    const queues: { stop(timeoutMs?: number): Promise<void> }[] = [];
    afterEach(async () => { await Promise.all(queues.splice(0).map(queue => queue.stop(100))); });

    /** One job, and counters for what the worker asks its store. */
    function store() {
        const seen = { claims: 0, reaps: 0, heartbeats: 0, completed: 0, failed: [] as string[] };
        let handedOut = false;
        const jobStore: JobStore = {
            ensureTable: async () => undefined,
            insert: async () => "1",
            fetch: async () => null,
            async claim() {
                seen.claims++;
                if (handedOut) return [];
                handedOut = true;
                const at = new Date().toISOString();
                return [{ id: "1", task: "t", payload: {}, status: "running", runAt: at, attempts: 1, maxAttempts: 1, lastError: null, createdAt: at, updatedAt: at }];
            },
            async complete() { seen.completed++; },
            async fail(_id, error) { seen.failed.push(error); },
            async reapExpired() { seen.reaps++; return 0; },
            async heartbeat() { seen.heartbeats++; return true; }
        };
        return { seen, jobStore };
    }

    it("lets a job with a 30-day timeout run", async () => {
        const { seen, jobStore } = store();
        const queue = createJobQueue(jobStore, { timeoutMs: MONTH, tasks: { t: () => pause(40).then(() => undefined) } });
        queues.push(queue);
        await queue.start();
        await pause(120);
        await patiently(() => expect(seen).toMatchObject({ completed: 1, failed: [] }));
    });

    it("does not reap, renew or poll over and over with very long intervals", async () => {
        const { seen, jobStore } = store();
        const queue = createJobQueue(jobStore, {
            visibilityTimeoutMs: 6 * MONTH, pollIntervalMs: MONTH, tasks: { t: () => pause(40).then(() => undefined) }
        });
        queues.push(queue);
        await queue.start();
        await pause(120);
        expect(seen.reaps).toBeLessThanOrEqual(1);
        expect(seen.heartbeats).toBe(0);
        expect(seen.claims).toBeLessThanOrEqual(3);
    });
});
