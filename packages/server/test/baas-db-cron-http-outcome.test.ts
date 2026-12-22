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
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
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
/** Set by a test whose receiver goes on working after its answer has begun. */
let work: ((res: ServerResponse) => Promise<void>) | undefined;

beforeEach(async () => {
    work = undefined;
    server = createServer((_req, res) => {
        res.writeHead(answer.status, answer.headers);
        if (work) {
            void work(res);
            return;
        }
        res.end(answer.body);
    });
    // A connection given back is closed soon; one with an unread body is not.
    server.keepAliveTimeout = 50;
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

async function waitUntil(condition: () => Promise<boolean>): Promise<void> {
    for (const deadline = Date.now() + 4_000; Date.now() < deadline;) {
        if (await condition()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error("it never happened");
}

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
        await waitUntil(async () => await openConnections() === 0);
    });

    it("does not cut off a job that answers first and reports as it goes", async () => {
        answer = { status: 200 };
        let outcome: string | undefined;
        work = async (res) => {
            res.on("close", () => { outcome ??= "cut off"; });
            // More than the sockets hold, so it also has to be read.
            for (let step = 0; step < 40; step++) {
                if (!res.write("x".repeat(256 * 1024))) await Promise.race([once(res, "drain"), once(res, "close")]);
                await new Promise(resolve => setTimeout(resolve, 5));
                if (outcome) return;
            }
            outcome = "done";
            res.end();
        };
        // Its answer is the outcome: the run does not wait for the rest.
        expect(await run()).toMatchObject({ success: true });
        await waitUntil(async () => outcome !== undefined);
        expect(outcome).toBe("done");
        await waitUntil(async () => await openConnections() === 0);
    });

    it("lets go of a failed job's connection at once", async () => {
        answer = { status: 500 };
        let closed = false;
        work = async (res) => {
            res.on("close", () => { closed = true; });
            res.write("still talking");
        };
        expect(await run()).toMatchObject({ success: false });
        await waitUntil(async () => closed);
    });
});
