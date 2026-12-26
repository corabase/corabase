import type { JobRecord, JobStore } from "../../src/jobs";

/** A store that keeps jobs in an array, with the real one's semantics. */
export function fakeStore() {
    const jobs: (JobRecord & { lockedAt: number | null; idempotencyKey?: string })[] = [];
    let nextId = 1;

    const store: JobStore & { jobs: typeof jobs } = {
        jobs,
        ensureTable: async () => undefined,
        async insert(job) {
            if (job.idempotencyKey && jobs.some(j =>
                j.idempotencyKey === job.idempotencyKey &&
                (j.status === "pending" || j.status === "running")
            )) {
                return null;
            }
            const id = String(nextId++);
            jobs.push({
                id,
                task: job.task,
                payload: job.payload,
                status: "pending",
                runAt: job.runAt.toISOString(),
                attempts: 0,
                maxAttempts: job.maxAttempts,
                lastError: null,
                createdAt: new Date(0).toISOString(),
                updatedAt: new Date(0).toISOString(),
                lockedAt: null,
                ...(job.idempotencyKey ? { idempotencyKey: job.idempotencyKey } : {})
            });
            return id;
        },
        async claim(limit, _workerId, tasks) {
            const now = Date.now();
            const claimed = jobs
                .filter(j => j.status === "pending" && Date.parse(j.runAt) <= now)
                .filter(j => tasks === undefined || tasks.includes(j.task))
                .slice(0, limit);
            for (const job of claimed) {
                job.status = "running";
                job.attempts += 1;
                job.lockedAt = now;
            }
            return claimed.map(j => ({ ...j }));
        },
        async complete(id) {
            const job = jobs.find(j => j.id === id);
            if (job) {
                job.status = "succeeded";
                job.lockedAt = null;
            }
        },
        async fail(id, error, retryAt) {
            const job = jobs.find(j => j.id === id);
            if (!job) return;
            job.lastError = error;
            job.lockedAt = null;
            if (retryAt) {
                job.status = "pending";
                job.runAt = retryAt.toISOString();
            } else {
                job.status = "failed";
            }
        },
        async reapExpired(visibilityTimeoutMs) {
            const cutoff = Date.now() - visibilityTimeoutMs;
            let count = 0;
            for (const job of jobs) {
                if (job.status !== "running" || job.lockedAt === null || job.lockedAt >= cutoff) continue;
                count++;
                job.lockedAt = null;
                job.status = job.attempts < job.maxAttempts ? "pending" : "failed";
                job.lastError = "Worker stopped responding; the job was reclaimed";
            }
            return count;
        },
        async fetch(id) {
            return jobs.find(j => j.id === id) ?? null;
        }
    };
    return store;
}
