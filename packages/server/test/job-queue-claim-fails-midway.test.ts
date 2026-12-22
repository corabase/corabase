import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { createJobQueue } from "../src/jobs";
import { fakeStore } from "./helpers/fake-job-store";
import { logger } from "../src/utils/logger";

afterEach(() => { jest.restoreAllMocks(); });

/**
 * One look for work is several claims once a task may not have every slot. The
 * jobs of the first are this worker's, whatever becomes of the next.
 */
describe("a look for work whose second claim fails", () => {
    it("runs the jobs the first one took, instead of leaving them claimed by nobody", async () => {
        jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const store = fakeStore();
        const { claim } = store;
        let claims = 0;
        store.claim = async (...args) => {
            if (++claims === 2) throw new Error("terminating connection due to administrator command");
            return claim(...args);
        };
        const ran: unknown[] = [];
        const queue = createJobQueue(store, { tasks: { mail: ({ id }) => { ran.push(id); }, other: () => undefined } });
        for (let i = 0; i < 5; i++) await queue.enqueue("mail", null, { maxAttempts: 1 });

        await queue.runOnce();

        expect(ran).toHaveLength(4);
        expect(store.jobs.filter(job => job.status === "running")).toHaveLength(0);
        await queue.runOnce();
        expect(store.jobs.every(job => job.status === "succeeded")).toBe(true);
    });

    it("still says so when the first one fails", async () => {
        const store = fakeStore();
        store.claim = async () => { throw new Error("no database"); };
        const queue = createJobQueue(store, { tasks: { mail: () => undefined, other: () => undefined } });
        await expect(queue.runOnce()).rejects.toThrow("no database");
    });
});
