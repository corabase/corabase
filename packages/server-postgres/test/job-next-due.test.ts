/**
 * When the next stored job is due, against a real Postgres (PGlite).
 *
 * A worker asks it when it starts and when it runs out of work, so that a
 * delayed job another process stored starts on time. It must be a look at one
 * index entry: `cora.jobs` also holds every finished job past weeks.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { DataDriver } from "@corabase/types";
import { createJobStore, type JobStore } from "../../server/src/jobs";

let db: PGlite;
let store: JobStore;
let statements: { sql: string; params: unknown[] }[];

function pgliteDriver(): Pick<DataDriver, "admin"> {
    return {
        admin: {
            async executeSql(sql: string, options?: { params?: unknown[] }) {
                if (options?.params) {
                    statements.push({ sql, params: options.params });
                    return (await db.query<Record<string, unknown>>(sql, options.params)).rows;
                }
                const results = await db.exec(sql);
                return results[results.length - 1]?.rows ?? [];
            }
        }
    };
}

beforeEach(async () => {
    statements = [];
    db = new PGlite();
    await db.waitReady;
    const made = createJobStore(pgliteDriver());
    if (!made) throw new Error("no job store");
    store = made;
    await store.ensureTable();
});

afterEach(async () => {
    await db.close();
});

const insert = (task: string, inMs: number) =>
    store.insert({ task, payload: null, runAt: new Date(Date.now() + inMs), maxAttempts: 3 });
const next = async (sinceMs: number, tasks?: readonly string[]) => {
    if (!store.nextRunIn) throw new Error("the store does not say");
    return store.nextRunIn(sinceMs, tasks);
};

describe("when the next job is due", () => {
    it("is the soonest of the worker's own tasks still to come", async () => {
        expect(await next(0, ["work"])).toBeNull();
        await insert("work", -60_000);
        await insert("other", 5_000);
        await insert("work", 90_000);
        await insert("work", 30_000);

        const due = await next(0, ["work"]);
        expect(due).toBeGreaterThan(20_000);
        expect(due).toBeLessThanOrEqual(30_000);
        expect(await next(0, [])).toBeNull();
        // One that came due since the worker looked is not lost between the two.
        expect(await next(120_000, ["work"])).toBeLessThan(-50_000);
        await store.claim(10, "worker", ["work"]);
        expect(await next(120_000, ["work"])).toBeGreaterThan(0);
    });

    it("is read off the index of the pending jobs", async () => {
        await db.exec(`
            INSERT INTO cora.jobs (task, status, run_at)
            SELECT 'work', CASE WHEN n % 50 = 0 THEN 'pending' ELSE 'succeeded' END, now() + (n - 10000) * interval '1 second'
              FROM generate_series(1, 20000) n;
            ANALYZE cora.jobs;`);
        await next(5, ["work", "other"]);
        const asked = statements[statements.length - 1];
        const { rows } = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN ${asked.sql}`, asked.params);
        const plan = rows.map(row => row["QUERY PLAN"]).join("\n");
        expect(plan).toContain("idx_jobs_runnable");
        expect(plan).not.toMatch(/Seq Scan|Sort/);
    });
});
