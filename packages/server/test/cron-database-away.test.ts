import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CronJobContext, CronJobDefinition, CronJobLogEntry } from "@corabase/types";
import { CronScheduler } from "../src/cron/cron-scheduler";
import type { CronJobPersistedState, CronStore } from "../src/cron/cron-store";
import { logger } from "../src/utils/logger";

/**
 * The database is away when a cron slot comes round, or goes away while its
 * job runs. A job with `catchUpWindowSeconds` waits for it and runs once; one
 * without runs as it always did, and its run reaches the history later.
 */
const at = (hour: number, minute = 0, second = 0) => new Date(2026, 6, 29, hour, minute, second);
const MINUTE = 60_000;

const refused = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED", syscall: "connect" });

/** One database's cron tables for several schedulers, and a switch that takes it away. */
function database() {
    const claims = new Set<string>();
    const logs: CronJobLogEntry[] = [];
    const written = new WeakSet<CronJobLogEntry>();
    const leases = new Map<string, { holder: string; until: number }>();
    const paused = new Set<string>();
    const db = { claims, logs, leases, paused, down: false, claimsTable: true, claimCalls: 0 };
    const answer = <T>(value: () => T) => async (): Promise<T> => {
        if (db.down) throw refused();
        return value();
    };
    const store: CronStore = {
        ensureTable: async () => undefined,
        insertLog: entry => answer(() => {
            if (written.has(entry)) return;
            written.add(entry);
            logs.push(entry);
        })(),
        fetchLogs: (jobId, limit = 50) => answer(() => logs.filter(entry => entry.jobId === jobId).reverse().slice(0, limit))(),
        fetchJobStats: answer(() => new Map()),
        tryClaimRun: (jobId, slot) => {
            db.claimCalls++;
            return answer(() => {
                if (!db.claimsTable) throw Object.assign(new Error('relation "cora.cron_claims" does not exist'), { code: "42P01" });
                const key = `${jobId}@${slot}`;
                if (claims.has(key)) return false;
                claims.add(key);
                return true;
            })();
        },
        saveEnabledOverride: async () => undefined,
        fetchJobStates: ids => answer(() => new Map<string, CronJobPersistedState>(
            ids.filter(id => paused.has(id)).map(id => [id, { enabled: false }])
        ))(),
        tryAcquireRunLease: (jobId, holder, ttl) => answer(() => {
            const live = leases.get(jobId);
            if (live && live.until > Date.now()) return { acquired: false as const, holder: live.holder };
            leases.set(jobId, { holder, until: Date.now() + ttl * 1000 });
            return { acquired: true as const };
        })(),
        releaseRunLease: (jobId, holder) => answer(() => {
            if (leases.get(jobId)?.holder === holder) leases.delete(jobId);
        })()
    };
    return { db, store };
}

let schedulers: CronScheduler[];
let runs: string[];
const hhmm = (date: Date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

function boot(store: CronStore, definition: Partial<CronJobDefinition>): CronScheduler {
    const scheduler = new CronScheduler();
    scheduler.setStore(store);
    scheduler.registerJobs([{
        id: "daily",
        definition: {
            schedule: "0 6 * * *",
            handler: (ctx: CronJobContext) => { runs.push(hhmm(ctx.scheduledAt)); },
            ...definition
        }
    }]);
    scheduler.start();
    schedulers.push(scheduler);
    return scheduler;
}

const advanceTo = (time: Date) => jest.advanceTimersByTimeAsync(time.getTime() - Date.now());

beforeEach(() => {
    jest.useFakeTimers({ now: at(5, 30) });
    schedulers = [];
    runs = [];
    for (const level of ["info", "warn", "error"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(async () => {
    const stopped = Promise.all(schedulers.map(scheduler => scheduler.stop(0)));
    await jest.advanceTimersByTimeAsync(1);
    await stopped;
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe("a job with a catch-up window, and the database away at its slot", () => {
    const window = { catchUpWindowSeconds: 3600 };

    it("waits for the database and runs once across replicas, with its claim and its history", async () => {
        const { db, store } = database();
        boot(store, window);
        boot(store, window);
        await advanceTo(at(5, 59));
        db.down = true;
        await advanceTo(at(6, 10));
        expect(runs).toEqual([]);

        db.down = false;
        await advanceTo(at(6, 12));

        expect(runs).toEqual(["06:00"]);
        expect([...db.claims]).toEqual([`daily@${at(6).toISOString()}`]);
        expect(db.logs).toHaveLength(1);
        expect(db.logs[0]).toMatchObject({ success: true, manual: false });
        expect(db.logs[0].logs[0]).toContain(`Catch-up run for missed slot ${at(6).toISOString()}`);

        // And both go on to the next one.
        await jest.advanceTimersByTimeAsync(24 * 60 * MINUTE);
        expect(runs).toEqual(["06:00", "06:00"]);
    });

    it("does not run twice when the process restarts within the window", async () => {
        const { db, store } = database();
        const first = boot(store, window);
        db.down = true;
        await advanceTo(at(6, 10));
        db.down = false;
        await advanceTo(at(6, 12));
        await first.stop();
        boot(store, window);
        await advanceTo(at(6, 40));

        expect(runs).toEqual(["06:00"]);
    });

    it("makes up a run that failed because the database went away under it", async () => {
        const { db, store } = database();
        let tries = 0;
        const handler = async (ctx: CronJobContext) => {
            tries++;
            if (tries === 1) {
                db.down = true;
                throw refused();
            }
            runs.push(hhmm(ctx.scheduledAt));
        };
        const [first] = [boot(store, { ...window, handler }), boot(store, { ...window, handler })];
        await advanceTo(at(6, 5));
        expect(tries).toBe(1);
        db.down = false;
        await advanceTo(at(6, 7));

        expect(runs).toEqual(["06:00"]);
        expect(db.logs).toHaveLength(1);
        expect(db.logs[0].success).toBe(true);
        expect(db.logs[0].logs.join("\n")).toContain("ECONNREFUSED");
        expect(first.getJob("daily")).toMatchObject({ totalRuns: 1, totalFailures: 0, state: "idle" });
    });

    it("does not make up a run whose mail server or cache went away, while the database answers", async () => {
        const { db, store } = database();
        let mails = 0;
        const dropped = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET", syscall: "read" });
        boot(store, { ...window, handler: () => { mails += 150; throw dropped; } });
        await advanceTo(at(6, 59));

        expect(mails).toBe(150);
        expect(db.logs.map(entry => entry.success)).toEqual([false]);
    });

    it("tries once more, not all through the window, when the database ended the run's connection and answers again", async () => {
        const { db, store } = database();
        let tries = 0;
        const ended = Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
        boot(store, { ...window, handler: () => { tries++; throw ended; } });
        await advanceTo(at(6, 59));

        expect(tries).toBe(2);
        expect(db.logs.map(entry => entry.success)).toEqual([false]);
    });

    it("runs the slot though another replica could not release its lease before the outage", async () => {
        const { db, store } = database();
        const every = { catchUpWindowSeconds: 1200, schedule: "0 * * * *" };
        let cut = false;
        // The replica whose run the outage cuts, and which then stays away for longer.
        const lagging = { on: false };
        const away = async (): Promise<never> => { throw refused(); };
        const cutStore: CronStore = {
            ...store,
            tryClaimRun: (id, slot) => lagging.on ? away() : store.tryClaimRun!(id, slot),
            fetchJobStates: ids => lagging.on ? away() : store.fetchJobStates!(ids),
            releaseRunLease: (id, holder) => lagging.on ? away() : store.releaseRunLease!(id, holder)
        };
        boot(cutStore, { ...every, timeoutSeconds: 7200, handler: async () => {
            await new Promise(resolve => setTimeout(resolve, 59 * MINUTE));
            cut = db.down = lagging.on = true;
            throw refused();
        } });
        await advanceTo(at(6, 0, 10));
        boot(store, every);
        await advanceTo(at(7, 5));
        expect(cut).toBe(true);
        db.down = false;
        await advanceTo(at(7, 5, 40));
        lagging.on = false;
        await advanceTo(at(7, 8));

        expect(runs).toEqual(["07:00"]);
        expect(db.logs.some(entry => entry.logs.join().includes("Skipped"))).toBe(false);
    });

    it("does not make up a run that failed for a reason of its own", async () => {
        const { db, store } = database();
        let tries = 0;
        boot(store, { ...window, handler: () => { tries++; throw new Error("bad data"); } });
        await advanceTo(at(6, 59));

        expect(tries).toBe(1);
        expect(db.logs).toHaveLength(1);
    });

    it("is recorded as missed, once and with the reason, when the database comes back past the window", async () => {
        const { db, store } = database();
        boot(store, window);
        boot(store, window);
        await advanceTo(at(5, 59));
        db.down = true;
        await advanceTo(at(7, 30));
        db.down = false;
        await advanceTo(at(7, 32));

        expect(runs).toEqual([]);
        expect(db.logs).toHaveLength(1);
        expect(db.logs[0]).toMatchObject({ success: false, manual: false, result: { skipped: true, reason: "missed" } });
        expect(db.logs[0].error).toContain(at(6).toISOString());
        expect(db.logs[0].error).toContain("database could not be reached");
        expect(db.claims.size).toBe(1);
    });

    it("records a missed slot also when the next one has come round by then", async () => {
        const { db, store } = database();
        boot(store, { catchUpWindowSeconds: 600, schedule: "0 * * * *" });
        await advanceTo(at(5, 59));
        db.down = true;
        await advanceTo(at(7, 5));
        db.down = false;
        await advanceTo(at(7, 7));

        expect(runs).toEqual(["07:00"]);
        expect(db.logs.filter(entry => entry.error?.includes(at(6).toISOString()))).toHaveLength(1);
        expect(db.logs).toHaveLength(2);
    });

    it("runs only the most recent of the slots an outage covered", async () => {
        const { db, store } = database();
        boot(store, { catchUpWindowSeconds: 6 * 3600, schedule: "*/10 * * * *" });
        db.down = true;
        await advanceTo(at(8, 5));
        db.down = false;
        await advanceTo(at(8, 9));
        expect(runs).toEqual(["08:00"]);

        await advanceTo(at(8, 21));
        expect(runs).toEqual(["08:00", "08:10", "08:20"]);
    });

    it("honours a pause made before the outage", async () => {
        const { db, store } = database();
        db.paused.add("daily");
        boot(store, window);
        db.down = true;
        await advanceTo(at(6, 10));
        db.down = false;
        await advanceTo(at(6, 59));

        expect(runs).toEqual([]);
        expect(db.claims.size).toBe(0);
    });

    it("waits also for the catch-up of a start that finds the database away", async () => {
        const { db, store } = database();
        jest.setSystemTime(at(6, 10));
        db.down = true;
        boot(store, window);
        await advanceTo(at(6, 15));
        db.down = false;
        await advanceTo(at(6, 17));

        expect(runs).toEqual(["06:00"]);
    });

    it("leaves the slot to the next start when it is stopped while it waits", async () => {
        const { db, store } = database();
        const first = boot(store, window);
        db.down = true;
        await advanceTo(at(6, 5));
        await first.stop();
        db.down = false;
        await advanceTo(at(6, 10));
        expect(runs).toEqual([]);

        boot(store, window);
        await advanceTo(at(6, 11));
        expect(runs).toEqual(["06:00"]);
    });

    it("does not repeat a slot that ran without a claim because the claims table was gone", async () => {
        const { db, store } = database();
        const first = boot(store, window);
        db.claimsTable = false;
        await advanceTo(at(6, 1));
        expect(runs).toEqual(["06:00"]);

        await first.stop();
        db.claimsTable = true;
        boot(store, window);
        await advanceTo(at(6, 40));
        expect(runs).toEqual(["06:00"]);
    });
});

describe("a job without a catch-up window, and the database away at its slot", () => {
    it("still runs on every replica, and each run reaches the history once the database is back", async () => {
        const { db, store } = database();
        boot(store, {});
        boot(store, {});
        await advanceTo(at(5, 59));
        db.down = true;
        await advanceTo(at(6, 10));
        expect(runs).toEqual(["06:00", "06:00"]);
        expect(db.logs).toEqual([]);

        db.down = false;
        await advanceTo(at(6, 12));
        expect(db.logs).toHaveLength(2);
        expect(db.logs.map(entry => entry.startedAt)).toEqual([at(6).toISOString(), at(6).toISOString()]);
        expect([...db.claims]).toEqual([`daily@${at(6).toISOString()}`]);
    });

    it("writes what it still holds when it is stopped just after the database came back", async () => {
        const { db, store } = database();
        const scheduler = boot(store, {});
        db.down = true;
        await advanceTo(at(6, 1));
        db.down = false;
        await scheduler.stop();

        expect(db.logs).toHaveLength(1);
    });

    it("is not kept off its next slots by a lease it could not release", async () => {
        const { db, store } = database();
        boot(store, { schedule: "* * * * *", handler: (ctx: CronJobContext) => {
            runs.push(hhmm(ctx.scheduledAt));
            if (runs.length === 1) db.down = true;
        } });
        await advanceTo(at(5, 31, 30));
        db.down = false;
        await advanceTo(at(5, 34, 30));

        expect(runs).toEqual(["05:31", "05:32", "05:33", "05:34"]);
        expect(db.logs.filter(entry => entry.result !== undefined)).toEqual([]);
    });
});
