/**
 * What an HTTP database cron job (`cora.cron_jobs`, kind `http`) counts as a
 * success, and what it leaves behind: only a 2xx is one — a redirect is never
 * followed, so a job answered with one did nothing — and the answer's body is
 * let go, or each run kept a connection open for good.
 *
 * Over real sockets, through the Node transport, with only the destination
 * guard told to accept loopback.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createServer, type Server } from "node:http";
import type { SQLAdmin } from "@corabase/types";
import { createCronJobsStore } from "../src/baas";
import { CronScheduler } from "../src/cron/cron-scheduler";

jest.mock("../src/services/outbound-post", () => {
    const actual = jest.requireActual<typeof import("../src/services/outbound-post")>("../src/services/outbound-post");
    return {
        ...actual,
        createOutboundPost: (): ReturnType<typeof actual.createOutboundPost> => async (url, init) => {
            const post = await actual.createNodePost({ lookup: async () => ["127.0.0.1"] }, () => undefined);
            if (!post) throw new Error("node:http is unavailable");
            return post(url, init);
        }
    };
});

let server: Server;
let answer: { status: number; headers?: Record<string, string>; body?: string };
let base: string;

beforeEach(async () => {
    server = createServer((_req, res) => {
        res.writeHead(answer.status, answer.headers);
        res.end(answer.body);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    base = `http://receiver.test:${address.port}`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

/** Run a job that posts to the receiver, once. */
async function run() {
    const row = {
        id: "a", name: "sync", schedule: "0 0 1 1 *", timezone: "UTC", kind: "http",
        config: { url: `${base}/sync` }, enabled: true, created_at: new Date(), updated_at: new Date()
    };
    const admin: SQLAdmin = {
        executeSql: async (sql: string) => /FROM "cora"\."cron_jobs"/.test(sql) ? [row] : []
    };
    const scheduler = new CronScheduler();
    await createCronJobsStore(admin).syncToScheduler(scheduler);
    return scheduler.triggerJob("db:sync");
}

const openConnections = () => new Promise<number>((resolve, reject) =>
    server.getConnections((error, count) => error ? reject(error) : resolve(count)));

describe("an HTTP database cron job", () => {
    it.each([200, 202, 204])("succeeds on a %i", async (status) => {
        answer = { status };
        expect(await run()).toMatchObject({ success: true });
    });

    it.each([301, 302, 307, 308])("fails on a %i, naming where it pointed", async (status) => {
        answer = { status, headers: { Location: "https://elsewhere.example/login" } };
        const log = await run();
        expect(log?.success).toBe(false);
        expect(log?.error).toContain(`status ${status}`);
        expect(log?.error).toContain("https://elsewhere.example/login");
    });

    it.each([404, 500])("fails on a %i", async (status) => {
        answer = { status };
        expect(await run()).toMatchObject({ success: false, error: expect.stringContaining(`status ${status}`) });
    });

    it("lets go of a body it does not read", async () => {
        answer = { status: 200, body: "x".repeat(1024 * 1024) };
        expect(await run()).toMatchObject({ success: true });
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(await openConnections()).toBe(0);
    });
});
