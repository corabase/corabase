import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createJobQueue, PermanentJobError } from "../src/jobs";
import { fakeStore } from "./helpers/fake-job-store";
import { logger } from "../src/utils/logger";

/**
 * What a job did and writing it down are two things: a database that is away
 * for a moment when a handler returns must not turn its success into a failure.
 */
describe("an outcome the database does not take at once", () => {
    beforeEach(() => { jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] }); });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    /** A store whose outcome writes fail while `down`. */
    function flakyStore() {
        const store = fakeStore();
        const state = { down: true, tries: 0 };
        const { complete, fail } = store;
        const orDown = async (write: () => Promise<void>) => {
            state.tries++;
            if (state.down) throw new Error("terminating connection due to administrator command");
            await write();
        };
        store.complete = (id, claim) => orDown(() => complete(id, claim));
        store.fail = (id, error, retryAt, claim) => orDown(() => fail(id, error, retryAt, claim));
        return { store, state };
    }

    it("records a success as one once the database is back, and runs the job once", async () => {
        const { store, state } = flakyStore();
        const handler = jest.fn(() => undefined);
        const queue = createJobQueue(store, { tasks: { pay: handler } });
        await queue.enqueue("pay");

        const ran = queue.runOnce();
        await jest.advanceTimersByTimeAsync(5_000);
        expect(state.tries).toBeGreaterThan(1);
        state.down = false;
        await jest.advanceTimersByTimeAsync(20_000);
        await ran;

        expect(await store.fetch("1")).toMatchObject({ status: "succeeded", lastError: null });
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it("records a failure as the failure it was", async () => {
        const { store, state } = flakyStore();
        const queue = createJobQueue(store, { tasks: { pay: () => { throw new PermanentJobError("card refused"); } } });
        await queue.enqueue("pay");

        const ran = queue.runOnce();
        await jest.advanceTimersByTimeAsync(1_000);
        state.down = false;
        await jest.advanceTimersByTimeAsync(20_000);
        await ran;

        const job = await store.fetch("1");
        expect(job?.status).toBe("failed");
        expect(job?.lastError).toContain("card refused");
    });

    it("keeps its claim while it tries, then leaves the job to the reaper and never calls it failed", async () => {
        const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { store, state } = flakyStore();
        const heartbeat = jest.fn(async () => true);
        store.heartbeat = heartbeat;
        const queue = createJobQueue(store, { tasks: { pay: () => undefined }, visibilityTimeoutMs: 15_000 });
        await queue.enqueue("pay");

        const ran = queue.runOnce();
        await jest.advanceTimersByTimeAsync(120_000);
        await ran;

        expect(heartbeat).toHaveBeenCalled();
        expect(await store.fetch("1")).toMatchObject({ status: "running", lastError: null });
        expect(error.mock.calls.map(([message]) => String(message)).join("\n")).toContain("\"pay\" succeeded");
        state.down = false;
        await store.reapExpired(15_000);
        expect((await store.fetch("1"))?.status).toBe("pending");
    });
});
