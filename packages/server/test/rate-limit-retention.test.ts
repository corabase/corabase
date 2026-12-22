/**
 * A hit is remembered for its own window, however often its store sweeps.
 *
 * One store holds counts of many windows: a day for one function's limit, a
 * quarter of an hour for sign-in. The memory store swept every key by its sweep
 * interval instead of the key's window, so it forgot any count longer than
 * that. The SQL store's fallback swept every five minutes: a limit of 200 a day
 * let 2,400 an hour through. And a backend with `rateLimit.windowMs` of a
 * minute kept every one-use mark for a minute.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createSqlRateLimitStore } from "../src/auth/sql-rate-limit-store";
import { MemoryRateLimitStore, type RateLimitStore } from "../src/auth/rate-limit-store";
import { fakeDataDriver } from "./helpers/server-b-fakes";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The SQL store on a database that refuses it: what an outage or a missing grant leaves. */
function sqlStoreWithoutATable(): RateLimitStore {
    const store = createSqlRateLimitStore(fakeDataDriver({
        admin: { executeSql: async () => { throw new Error("permission denied"); } }
    }));
    if (!store) throw new Error("no store");
    return store;
}

/** The SQL store whose table is there and whose counts cannot be read. */
function sqlStoreThatCannotCount(): RateLimitStore {
    const store = createSqlRateLimitStore(fakeDataDriver({
        admin: { executeSql: async (sql: string) => { if (/WITH bumped/.test(sql)) throw new Error("connection reset"); return []; } }
    }));
    if (!store) throw new Error("no store");
    return store;
}

describe.each<[string, () => RateLimitStore]>([
    ["the SQL store, without its table", sqlStoreWithoutATable],
    ["the SQL store, when a count cannot be read", sqlStoreThatCannotCount],
    ["a memory store swept more often than the window", () => new MemoryRateLimitStore(MINUTE)]
])("%s", (_name, open) => {
    let store: RateLimitStore;
    beforeEach(() => {
        jest.useFakeTimers({ now: 0 });
        store = open();
    });
    afterEach(() => {
        store.dispose?.();
        jest.useRealTimers();
    });

    const spend = async (key: string, windowMs: number, limit: number): Promise<number> => {
        let allowed = 0;
        while ((await store.hit(key, windowMs, limit)).allowed) allowed++;
        return allowed;
    };

    it("holds limits of different windows to what each one says", async () => {
        let daily = 0;
        let signIns = 0;
        for (let minute = 0; minute < 60; minute++) {
            daily += await spend("fn:speak:room", DAY, 200);
            signIns += await spend("auth-strict:1.2.3.4", 15 * MINUTE, 50);
            await jest.advanceTimersByTimeAsync(MINUTE);
        }
        expect(daily).toBe(200);
        // Four quarters of an hour, and not one hit more.
        expect(signIns).toBe(200);
    });

    it("lets the caller in again once its own window has passed", async () => {
        expect(await spend("k", 10 * MINUTE, 3)).toBe(3);
        await jest.advanceTimersByTimeAsync(10 * MINUTE);
        expect(await spend("k", 10 * MINUTE, 3)).toBe(3);
    });
});

it("still forgets a key once its window has passed", async () => {
    jest.useFakeTimers({ now: 0 });
    const store = new MemoryRateLimitStore(MINUTE);
    try {
        // A window that never empties is a key that never leaves memory.
        const deleted = jest.spyOn(Map.prototype, "delete");
        await store.hit("short", 2 * MINUTE, 5);
        await store.hit("long", 10 * MINUTE, 5);
        jest.advanceTimersByTime(3 * MINUTE);
        expect(deleted.mock.calls.map(([key]) => key).filter(key => key === "short" || key === "long")).toEqual(["short"]);
        jest.advanceTimersByTime(8 * MINUTE);
        expect(deleted.mock.calls.map(([key]) => key).filter(key => key === "short" || key === "long")).toEqual(["short", "long"]);
        deleted.mockRestore();
    } finally {
        store.dispose();
        jest.useRealTimers();
    }
});
