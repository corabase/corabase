import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createJobQueue, type JobContext } from "../src/jobs";
import { WebhookDispatcher, WEBHOOK_DELIVERY_TASK, type QueuedWebhookDelivery, type WebhookConfig } from "../src/services/webhook-service";
import { fakeStore } from "./helpers/fake-job-store";
import { logger } from "../src/utils/logger";

/**
 * The webhook recipe registers a dispatcher of the application's own for the
 * task the backend already delivers Studio's webhooks under. Each delivery
 * goes to the one that knows its webhook, and one that nobody knows is not
 * recorded as sent.
 */
const hook = (id: string, enabled = true): WebhookConfig => ({ id, url: `http://127.0.0.1:9/${id}`, events: ["*"], table: "orders", enabled });

let called: string[];

beforeEach(() => {
    called = [];
    jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        called.push(String(url));
        return new Response("ok");
    });
    jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    jest.spyOn(logger, "info").mockImplementation(() => undefined);
    jest.spyOn(logger, "error").mockImplementation(() => undefined);
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

function backendAndRecipe() {
    const store = fakeStore();
    const queue = createJobQueue(store);
    const dispatcherOf = (webhooks: WebhookConfig[]) => {
        const dispatcher = new WebhookDispatcher({ jobQueue: queue, allowPrivateNetworks: true });
        dispatcher.setWebhooks(webhooks);
        queue.register(WEBHOOK_DELIVERY_TASK, (ctx: JobContext<QueuedWebhookDelivery>) => dispatcher.deliverQueuedJob(ctx.payload, ctx));
        return dispatcher;
    };
    const studio = dispatcherOf([hook("studio")]);
    const recipe = dispatcherOf([hook("recipe"), hook("off", false)]);
    return { store, queue, studio, recipe };
}

describe("a dispatcher registered over the built-in one", () => {
    it("is not reported as a handler that lost, since both keep their webhooks", () => {
        const { queue } = backendAndRecipe();
        expect(logger.warn).not.toHaveBeenCalled();
        // One that keeps every job would take Studio's: the rule is said, once.
        expect(jest.mocked(logger.info).mock.calls.filter(([line]) => line.includes("deliverQueuedJob"))).toHaveLength(1);

        queue.register("send-invoice", async () => undefined);
        queue.register("send-invoice", async () => undefined);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("send-invoice"));
    });

    it("leaves the webhooks created in Studio delivered", async () => {
        const { store, queue, studio, recipe } = backendAndRecipe();

        studio.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
        recipe.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
        await new Promise(resolve => setImmediate(resolve));
        await queue.runOnce();

        expect(called.sort()).toEqual(["http://127.0.0.1:9/recipe", "http://127.0.0.1:9/studio"]);
        expect(store.jobs.map(job => job.status)).toEqual(["succeeded", "succeeded"]);
    });

    it("does not take a failure of its own webhook to the built-in one", async () => {
        const { store, queue, recipe } = backendAndRecipe();
        jest.mocked(globalThis.fetch).mockResolvedValue(new Response("no", { status: 500 }));

        recipe.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
        await new Promise(resolve => setImmediate(resolve));
        await queue.runOnce();

        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(store.jobs[0]).toMatchObject({ status: "pending", attempts: 1 });
        expect(store.jobs[0].lastError).toContain("responded 500");
    });
});

describe("a delivery whose webhook nobody knows", () => {
    it("waits for a process that does, as during a deploy", async () => {
        const { store, queue, recipe } = backendAndRecipe();
        await queue.enqueue(WEBHOOK_DELIVERY_TASK, { webhookId: "new", event: "INSERT", payload: {} }, { maxAttempts: 15 });
        await queue.runOnce();
        expect(store.jobs[0].status).toBe("pending");

        recipe.setWebhooks([hook("new")]);
        store.jobs[0].runAt = new Date(0).toISOString();
        await queue.runOnce();

        expect(called).toEqual(["http://127.0.0.1:9/new"]);
        expect(store.jobs[0].status).toBe("succeeded");
    });

    it("ends as failed within the hour, naming the webhook, and never as succeeded", async () => {
        const { store, queue } = backendAndRecipe();
        await queue.enqueue(WEBHOOK_DELIVERY_TASK, { webhookId: "deleted", event: "INSERT", payload: {} }, { maxAttempts: 15 });
        const started = Date.now();
        let last = started;
        for (let i = 0; i < 15 && store.jobs[0].status !== "failed"; i++) {
            last = Math.max(last, Date.parse(store.jobs[0].runAt));
            jest.useFakeTimers({ now: last, doNotFake: ["nextTick", "queueMicrotask", "setImmediate"] });
            await queue.runOnce();
        }

        expect(store.jobs[0].status).toBe("failed");
        expect(store.jobs[0].lastError).toContain("\"deleted\"");
        expect(last - started).toBeLessThan(60 * 60_000);
        expect(called).toEqual([]);
    });

    it("keeps one that waited for its receiver for hours, when a restarted worker takes it before its webhook is registered", async () => {
        const { store, queue, recipe } = backendAndRecipe();
        await queue.enqueue(WEBHOOK_DELIVERY_TASK, { webhookId: "late", event: "INSERT", payload: {} }, { maxAttempts: 15 });
        store.jobs[0].attempts = 8;
        await queue.runOnce();
        expect(store.jobs[0]).toMatchObject({ status: "pending", attempts: 9 });

        recipe.setWebhooks([hook("late")]);
        store.jobs[0].runAt = new Date(0).toISOString();
        await queue.runOnce();
        expect(called).toEqual(["http://127.0.0.1:9/late"]);
    });

    it("fails at once for a webhook that is switched off", async () => {
        const { store, queue } = backendAndRecipe();
        await queue.enqueue(WEBHOOK_DELIVERY_TASK, { webhookId: "off", event: "INSERT", payload: {} }, { maxAttempts: 15 });
        await queue.runOnce();

        expect(store.jobs[0]).toMatchObject({ status: "failed", attempts: 1 });
        expect(store.jobs[0].lastError).toMatch(/"off".*disabled/);
        expect(called).toEqual([]);
    });
});
