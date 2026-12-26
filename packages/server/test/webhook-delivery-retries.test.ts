import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createJobQueue, type JobContext } from "../src/jobs";
import {
    WebhookDispatcher, WEBHOOK_DELIVERY_TASK,
    type QueuedWebhookDelivery, type WebhookConfig, type WebhookDeliveryResult
} from "../src/services/webhook-service";
import { fakeStore } from "./helpers/fake-job-store";
import { logger } from "../src/utils/logger";

/**
 * How long a queued delivery is kept trying, on a clock that is moved: a
 * receiver may be down for a day and still get what it missed.
 */
const HOUR = 60 * 60_000;
const WEBHOOK: WebhookConfig = { id: "wh-1", url: "http://127.0.0.1:9/hook", events: ["*"], table: "orders", enabled: true };

let answer: () => Response;
let sent: number[];
let started: number;

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
    started = Date.now();
    sent = [];
    answer = () => new Response("down", { status: 503 });
    jest.spyOn(globalThis, "fetch").mockImplementation(async () => {
        sent.push(Date.now() - started);
        return answer();
    });
    jest.spyOn(logger, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/** A dispatcher and its queue, wired as the backend and the webhook recipe wire them. */
async function outage() {
    const store = fakeStore();
    const results: WebhookDeliveryResult[] = [];
    const queue = createJobQueue(store);
    const dispatcher = new WebhookDispatcher({
        jobQueue: queue, allowPrivateNetworks: true, onDelivery: result => { results.push(result); }
    });
    dispatcher.setWebhooks([WEBHOOK]);
    queue.register(WEBHOOK_DELIVERY_TASK, (ctx: JobContext<QueuedWebhookDelivery>) => dispatcher.deliverQueuedJob(ctx.payload, ctx));
    dispatcher.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
    await jest.advanceTimersByTimeAsync(0);

    /** Move the clock to `until` after the start, running what comes due. */
    const passTo = async (until: number) => {
        for (;;) {
            const next = store.jobs.find(job => job.status === "pending");
            const due = next ? Date.parse(next.runAt) - started : Infinity;
            if (due > until) break;
            jest.setSystemTime(started + due);
            await queue.runOnce();
        }
        jest.setSystemTime(started + until);
    };
    return { store, queue, results, passTo };
}

describe("a queued delivery to a receiver that is down", () => {
    it("arrives when the receiver is back after a day", async () => {
        const { store, passTo } = await outage();

        await passTo(24 * HOUR);
        expect(store.jobs[0].status).toBe("pending");
        answer = () => new Response("ok");
        await passTo(48 * HOUR);

        expect(store.jobs[0].status).toBe("succeeded");
        expect(store.jobs).toHaveLength(1);
    });

    it("is tried soon at first, then less and less often, and never more than twenty times", async () => {
        const { passTo } = await outage();

        await passTo(72 * HOUR);

        const waits = sent.slice(1).map((at, i) => at - sent[i]);
        expect(waits[0]).toBeLessThanOrEqual(10_000);
        expect(Math.max(...waits)).toBeLessThanOrEqual(4 * HOUR);
        expect(sent.length).toBeLessThanOrEqual(20);
        expect(sent[sent.length - 1]).toBeGreaterThanOrEqual(24 * HOUR);
        for (let i = 2; i < waits.length; i++) expect(waits[i] * 1.5).toBeGreaterThan(waits[i - 1]);
    });

    it("spreads the retries of deliveries that failed together", async () => {
        jest.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.999);
        const [a, b] = [await outage(), await outage()];
        await a.queue.runOnce();
        await b.queue.runOnce();

        expect(a.store.jobs[0].runAt).not.toBe(b.store.jobs[0].runAt);
    });

    it("says it gave up: in the log, on the row and to onDelivery", async () => {
        const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { store, results, passTo } = await outage();

        await passTo(72 * HOUR);

        expect(store.jobs[0].status).toBe("failed");
        expect(store.jobs[0].lastError).toMatch(/Webhook "wh-1".*given up after \d+ attempts.*503/);
        expect(error.mock.calls.map(call => JSON.stringify(call)).join("\n")).toMatch(/wh-1.*given up/);
        expect(results.filter(result => result.givenUp)).toEqual([results[results.length - 1]]);
    });
});

describe("an onDelivery that throws", () => {
    it("does not have a delivery that arrived sent again", async () => {
        const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        answer = () => new Response("ok");
        const store = fakeStore();
        const queue = createJobQueue(store);
        const dispatcher = new WebhookDispatcher({
            jobQueue: queue, allowPrivateNetworks: true, onDelivery: () => { throw new Error("metrics are down"); }
        });
        dispatcher.setWebhooks([WEBHOOK]);
        queue.register(WEBHOOK_DELIVERY_TASK, (ctx: JobContext<QueuedWebhookDelivery>) => dispatcher.deliverQueuedJob(ctx.payload, ctx));
        dispatcher.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
        await jest.advanceTimersByTimeAsync(0);
        await queue.runOnce();

        expect(store.jobs[0].status).toBe("succeeded");
        expect(sent).toHaveLength(1);
        expect(error.mock.calls.map(call => JSON.stringify(call)).join()).toContain("onDelivery threw");
    });
});

describe("another task on the same queue", () => {
    it("keeps the queue's own attempts and backoff", async () => {
        const { store, queue } = await outage();
        queue.register("mail", () => { throw new Error("no"); });
        await queue.enqueue("mail");
        await queue.runOnce();

        const mail = store.jobs.find(job => job.task === "mail")!;
        expect(mail.maxAttempts).toBe(3);
        expect(Date.parse(mail.runAt) - Date.now()).toBe(1_000);
    });
});
