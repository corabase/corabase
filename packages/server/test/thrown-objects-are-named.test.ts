import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CronJobDefinition } from "@corabase/types";
import { CronScheduler } from "../src/cron/cron-scheduler";
import { waitUntil } from "../src/functions/wait-until";
import { installUnhandledRejectionHandler } from "../src/init/process-safety";
import { createJobQueue } from "../src/jobs";
import { logger } from "../src/utils/logger";
import { fakeStore } from "./helpers/fake-job-store";

/**
 * `if (error) throw error`, with the plain object several SDKs return, failed
 * a job for the reason `[object Object]`: in the jobs table, in the cron log
 * the Studio shows, and in the server's own.
 */
const refused = { message: "card declined", code: "card_error" };
const failing = async () => { throw refused; };

let error: jest.SpiedFunction<typeof logger.error>;
const logged = () => error.mock.calls.map(([line, fields]) => `${line} ${String(fields?.error)}`).join("\n");

beforeEach(() => {
    error = jest.spyOn(logger, "error").mockImplementation(() => undefined);
    jest.spyOn(logger, "info").mockImplementation(() => undefined);
});
afterEach(() => { jest.restoreAllMocks(); });

describe("the reason of a failure that threw an object", () => {
    it("is kept on a job", async () => {
        const store = fakeStore();
        const queue = createJobQueue(store, { tasks: { charge: failing } });
        await queue.enqueue("charge", {}, { maxAttempts: 1 });
        queue.start();
        for (let i = 0; i < 100 && store.jobs[0].status !== "failed"; i++) await new Promise(resolve => setTimeout(resolve, 10));
        await queue.stop(0);
        expect(store.jobs[0].lastError).toBe("card declined");
        expect(logged()).toContain("card declined");
    });

    it("is kept on a cron run", async () => {
        const definition: CronJobDefinition = { schedule: "0 * * * *", name: "charge", handler: failing };
        const scheduler = new CronScheduler();
        scheduler.registerJobs([{ id: "charge", definition }]);
        expect(await scheduler.triggerJob("charge")).toMatchObject({ success: false, error: "card declined" });
        scheduler.stop();
    });

    it("is logged for work left running after an answer", async () => {
        waitUntil(undefined, failing());
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(logged()).toContain("card declined");
    });

    it("is logged for a promise nobody awaited", () => {
        const uninstall = installUnhandledRejectionHandler();
        const [handler] = process.listeners("unhandledRejection").slice(-1);
        handler(refused, Promise.resolve());
        uninstall?.();
        expect(logged()).toContain("card declined");
    });
});
