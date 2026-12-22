/**
 * A database cron job (`cora.cron_jobs`) has one enabled state, whichever door
 * it is switched from.
 *
 * Studio switches such a job in two places: "Database jobs" edits its row, and
 * the job list pauses and resumes it as it does a code job, through the
 * override in `cora.cron_job_state`. The override won and nothing cleared it,
 * so a job switched off in Database jobs kept running, one switched on stayed
 * off, and a job deleted and made again under its old name never ran.
 *
 * Two replicas over one Postgres (PGlite), each with its own scheduler and
 * store; B learns of a change as it does in a fleet, by reloading.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { isSQLAdmin, type DataDriver, type SQLAdmin } from "@corabase/types";
import { ensureBaasCatalogTables, createCronJobsStore, type CronJobsStore } from "../../server/src/baas";
import { createCronStore } from "../../server/src/cron/cron-store";
import { CronScheduler } from "../../server/src/cron/cron-scheduler";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { sqlDriver } from "./helpers/spg-a-driver";

let db: PGlite;
let driver: DataDriver;

interface Replica {
    scheduler: CronScheduler;
    jobs: CronJobsStore;
}

function sqlAdmin(): SQLAdmin {
    const admin = driver.admin;
    if (!isSQLAdmin(admin)) throw new Error("no SQL admin");
    return admin;
}

async function replica(): Promise<Replica> {
    const scheduler = new CronScheduler();
    scheduler.setStore(createCronStore(driver)!);
    const jobs = createCronJobsStore(sqlAdmin());
    await jobs.syncToScheduler(scheduler);
    return { scheduler, jobs };
}

const purge = { name: "purge", schedule: "0 3 * * *", kind: "sql", config: { sql: "select 1" } } as const;

let a: Replica;
let b: Replica;

/** Whether the job's next slot runs, on each replica, and what Database jobs shows. */
async function enabled(name = "purge") {
    await b.jobs.syncToScheduler(b.scheduler);
    return {
        a: (await a.scheduler.fetchJob(`db:${name}`))?.enabled,
        b: (await b.scheduler.fetchJob(`db:${name}`))?.enabled,
        listed: (await b.jobs.list()).find(job => job.name === name)?.enabled
    };
}
const everywhere = (on: boolean) => ({ a: on, b: on, listed: on });

beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    driver = sqlDriver(async (sql, options) => {
        if (options?.params) return (await db.query<Record<string, unknown>>(sql, options.params)).rows;
        const results = await db.exec(sql);
        return (results[results.length - 1]?.rows ?? []) as Record<string, unknown>[];
    }, { key: "postgres" });
    await ensureBaasCatalogTables(sqlAdmin());
    await createCronStore(driver)!.ensureTable();
    a = await replica();
    b = await replica();
});

afterEach(async () => {
    await db.close();
});

describe("a database cron job's enabled switch", () => {
    it("is off once Database jobs switches it off, after a pause and a resume in the job list", async () => {
        const job = await a.jobs.create(purge);
        await a.scheduler.persistJobEnabled("db:purge", false);
        await a.scheduler.persistJobEnabled("db:purge", true);
        expect(await enabled()).toEqual(everywhere(true));

        const updated = await a.jobs.update(job.id, { enabled: false });
        expect(updated.enabled).toBe(false);
        expect(await enabled()).toEqual(everywhere(false));
    });

    it("is on once Database jobs switches it on, after a pause in the job list", async () => {
        const job = await a.jobs.create(purge);
        await a.scheduler.persistJobEnabled("db:purge", false);
        // Database jobs says what the job does, not what its row says.
        expect(await enabled()).toEqual(everywhere(false));

        await a.jobs.update(job.id, { enabled: true });
        expect(await enabled()).toEqual(everywhere(true));
        // And the job list still has the last word when it is used last.
        await b.scheduler.persistJobEnabled("db:purge", false);
        expect(await enabled()).toEqual(everywhere(false));
    });

    it("runs again when it is deleted and made again under the same name", async () => {
        const job = await a.jobs.create(purge);
        await a.scheduler.persistJobEnabled("db:purge", false);
        await a.jobs.remove(job.id);
        await a.jobs.create(purge);
        expect(await enabled()).toEqual(everywhere(true));
    });

    it("starts as it was created over an override left by an earlier job of that name", async () => {
        await db.exec("INSERT INTO cora.cron_job_state (job_id, enabled) VALUES ('db:purge', false)");
        await a.jobs.create(purge);
        expect(await enabled()).toEqual(everywhere(true));
    });

    it("stays paused through a new schedule and a new name, and leaves nothing behind under the old one", async () => {
        const job = await a.jobs.create(purge);
        await a.scheduler.persistJobEnabled("db:purge", false);

        await a.jobs.update(job.id, { schedule: "0 4 * * *" });
        expect(await enabled()).toEqual(everywhere(false));

        await a.jobs.update(job.id, { name: "sweep" });
        expect(await enabled("sweep")).toEqual(everywhere(false));
        expect(await enabled("purge")).toEqual({ a: undefined, b: undefined, listed: undefined });
        expect((await db.query("SELECT 1 FROM cora.cron_job_state WHERE job_id = 'db:purge' AND enabled IS NOT NULL")).rows).toEqual([]);
    });

    it("takes a name an earlier job was paused under, without its pause", async () => {
        await db.exec("INSERT INTO cora.cron_job_state (job_id, enabled) VALUES ('db:sweep', false)");
        const job = await a.jobs.create(purge);
        await a.jobs.update(job.id, { name: "sweep" });
        expect(await enabled("sweep")).toEqual(everywhere(true));
    });

    it("changes neither the job nor its pause when the new name is taken", async () => {
        const job = await a.jobs.create(purge);
        await a.jobs.create({ ...purge, name: "sweep" });
        await a.scheduler.persistJobEnabled("db:purge", false);
        await expect(a.jobs.update(job.id, { name: "sweep", enabled: true })).rejects.toThrow();
        expect(await enabled()).toEqual(everywhere(false));
    });

    it("works on a database whose job state table is not there", async () => {
        await db.exec("DROP TABLE cora.cron_job_state CASCADE");
        const job = await a.jobs.create(purge);
        await a.jobs.update(job.id, { enabled: false });
        expect((await a.jobs.list()).map(j => j.enabled)).toEqual([false]);
        expect(await a.jobs.remove(job.id)).toBe(true);
    });
});
