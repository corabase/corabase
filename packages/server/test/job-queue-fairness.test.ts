import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createJobQueue, type JobContext, type JobQueue } from "../src/jobs";
import { WebhookDispatcher, WEBHOOK_DELIVERY_TASK, type QueuedWebhookDelivery, type WebhookConfig } from "../src/services/webhook-service";
import { fakeStore } from "./helpers/fake-job-store";
import { logger } from "../src/utils/logger";

/** A receiver, or any task, that hangs costs the others nothing but its own slots. */
let queue: JobQueue;

beforeEach(() => {
    jest.useFakeTimers({ now: 0 });
    jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    jest.spyOn(logger, "info").mockImplementation(() => undefined);
});
afterEach(async () => {
    const stopped = queue.stop(0);
    await jest.advanceTimersByTimeAsync(60_000);
    await stopped;
    jest.useRealTimers();
    jest.restoreAllMocks();
});

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe("a task whose jobs all hang", () => {
    it("leaves a slot for the others, which start at once", async () => {
        const store = fakeStore();
        const mailed: number[] = [];
        queue = createJobQueue(store, { tasks: { slow: () => wait(10_000), mail: () => { mailed.push(Date.now()); } } });
        for (let i = 0; i < 100; i++) await queue.enqueue("slow");
        queue.start();
        await jest.advanceTimersByTimeAsync(1_000);

        await queue.enqueue("mail");
        await jest.advanceTimersByTimeAsync(100);
        await queue.enqueue("mail");
        await jest.advanceTimersByTimeAsync(100);

        expect(mailed).toHaveLength(2);
    });

    it("keeps its own slots full, taking the next job as soon as one ends, without asking in between", async () => {
        const store = fakeStore();
        const claim = jest.spyOn(store, "claim");
        queue = createJobQueue(store, { tasks: { slow: () => wait(10_000), mail: () => undefined } });
        for (let i = 0; i < 12; i++) await queue.enqueue("slow");
        queue.start();

        await jest.advanceTimersByTimeAsync(9_000);
        expect(store.jobs.filter(job => job.status === "running")).toHaveLength(4);
        expect(claim.mock.calls.length).toBeLessThan(10);
        await jest.advanceTimersByTimeAsync(21_500);

        expect(store.jobs.filter(job => job.status === "succeeded")).toHaveLength(12);
    });

    it("has every slot when it is the only task there is", async () => {
        const store = fakeStore();
        queue = createJobQueue(store, { tasks: { slow: () => wait(10_000) } });
        for (let i = 0; i < 12; i++) await queue.enqueue("slow");
        queue.start();
        await jest.advanceTimersByTimeAsync(1_000);

        expect(store.jobs.filter(job => job.status === "running")).toHaveLength(5);
    });
});

describe("a webhook receiver that hangs", () => {
    const hook = (id: string): WebhookConfig => ({ id, url: `http://127.0.0.1:9/${id}`, events: ["*"], table: id, enabled: true });

    const aborted = (signal: AbortSignal | null | undefined, fail: (error: Error) => void) =>
        signal?.addEventListener("abort", () => fail(new Error("This operation was aborted")));

    it.each<[string, (signal: AbortSignal | null | undefined) => Promise<Response>]>([
        ["before it answers", signal => new Promise((_, reject) => { aborted(signal, reject); })],
        ["after the headers of an answer", async signal => new Response(new ReadableStream({
            start: controller => { aborted(signal, error => controller.error(error)); }
        }), { status: 500 })]
    ])("%s does not hold up the deliveries of the other webhooks", async (_when, hang) => {
        const asked: string[] = [];
        jest.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
            asked.push(String(url));
            return String(url).endsWith("/fine") ? Promise.resolve(new Response("ok")) : hang(init?.signal);
        });
        const store = fakeStore();
        queue = createJobQueue(store);
        const dispatcher = new WebhookDispatcher({ jobQueue: queue, allowPrivateNetworks: true });
        dispatcher.setWebhooks([hook("hangs"), hook("fine")]);
        queue.register(WEBHOOK_DELIVERY_TASK, (ctx: JobContext<QueuedWebhookDelivery>) => dispatcher.deliverQueuedJob(ctx.payload, ctx));
        queue.start();
        for (let i = 0; i < 200; i++) dispatcher.enqueueEntityChange("hangs", "INSERT", String(i), { id: i });
        await jest.advanceTimersByTimeAsync(20_000);

        dispatcher.enqueueEntityChange("fine", "INSERT", "1", { id: 1 });
        await jest.advanceTimersByTimeAsync(10_500);

        expect(asked.filter(url => url.endsWith("/fine"))).toHaveLength(1);
        const hanging = asked.filter(url => url.endsWith("/hangs")).length;
        expect(hanging).toBeGreaterThanOrEqual(3);
        expect(hanging).toBeLessThan(20);
        expect(store.jobs.filter(job => job.status === "failed")).toHaveLength(0);
    });
});
