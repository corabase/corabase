import { queue, resetDeclaredResources, type QueueJobContext } from "@corabase/types";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import { queueJobHandlers } from "../src/queues/runtime";
import type { JobContext } from "../src/jobs/types";

describe("a queue handler's context", () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
        resetDeclaredResources();
        resetDeprecationWarningsForTests();
        warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => {
        warn.mockRestore();
        resetDeclaredResources();
    });

    it("has every name a job handler's has, and `jobId` as the old one of `id`", async () => {
        const seen: { payload: unknown; context: QueueJobContext }[] = [];
        queue<{ order: number }>("emails").handler((payload, context) => {
            seen.push({ payload, context });
        });
        const job: JobContext = {
            id: "j-1", task: "queue:emails", payload: { order: 7 }, attempt: 2, maxAttempts: 5, signal: new AbortController().signal
        };
        const run: (ctx: JobContext<never>) => unknown = queueJobHandlers()["queue:emails"];
        await run(job as JobContext<never>);

        const { payload, ...names } = job;
        expect(seen).toHaveLength(1);
        expect(seen[0].payload).toEqual(payload);
        expect(seen[0].context).toMatchObject({ ...names, queue: "emails" });
        expect(warn).not.toHaveBeenCalled();

        expect([seen[0].context.jobId, seen[0].context.jobId]).toEqual(["j-1", "j-1"]);
        expect(warn.mock.calls.map(call => String(call[0]))).toEqual([expect.stringContaining("use `id`")]);
    });
});
