/**
 * What a claim costs, asked of a real Postgres (PGlite).
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { DataDriver } from "@corabase/types";
import { createJobStore, type JobStore } from "../../server/src/jobs";

let db: PGlite;
let store: JobStore;
let statements: { sql: string; params: unknown[] }[];

beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    statements = [];
    const driver: Pick<DataDriver, "admin"> = {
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
    const created = createJobStore(driver);
    if (!created) throw new Error("PGlite speaks SQL");
    store = created;
    await store.ensureTable();
});

afterEach(async () => { await db.close(); });

describe("a claim for the tasks that still have a slot", () => {
    it("does not read the backlog of the task that has none", async () => {
        // Deliveries that came due while their receiver was down.
        await db.exec(`
            INSERT INTO cora.jobs (task, run_at, attempts, max_attempts)
            SELECT 'webhook', now() - n * interval '1 second', 8, 15 FROM generate_series(1, 20000) n;
            ANALYZE cora.jobs;`);
        await store.insert({ task: "mail", payload: null, runAt: new Date(Date.now() - 1_000), maxAttempts: 3 });
        const jobs = await store.claim(1, "worker", ["mail", "digest"]);
        expect(jobs.map(job => job.task)).toEqual(["mail"]);

        const { sql, params } = statements[statements.length - 1];
        const { rows } = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${sql}`, params);
        const passedOver = rows.flatMap(row => [...row["QUERY PLAN"].matchAll(/Rows Removed by Filter: (\d+)/g)].map(match => Number(match[1])));
        expect(Math.max(0, ...passedOver)).toBeLessThan(1_000);
    });
});
