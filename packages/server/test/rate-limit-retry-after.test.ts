/**
 * A client that waits exactly as long as it is told is let in.
 *
 * The SQL store answered every refusal with the end of the current window. It
 * counts the window before too, fading as this one passes, so at that moment
 * the full window it had just closed still counted: the client came back as
 * told, was refused again, and was told to wait another window. The other way
 * round, a caller held back only by the fading window was told to wait for the
 * whole of this one. The memory store answered with the moment its oldest hit
 * leaves, which lets nobody in when the key holds more hits than this limit
 * allows — one address counts under both the data API's limit and the
 * functions' looser one.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { createSqlRateLimitStore } from "../src/auth/sql-rate-limit-store";
import { MemoryRateLimitStore, type RateLimitStore } from "../src/auth/rate-limit-store";
import { fakeDataDriver } from "./helpers/server-b-fakes";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

/** The bucket table, in memory: the increments and the refund the statements make. */
function bucketTable() {
    const hits = new Map<string, number>();
    const at = (key: unknown, bucket: unknown) => `${String(key)}@${String(bucket)}`;
    return async (sql: string, options?: { params?: unknown[] }): Promise<Record<string, unknown>[]> => {
        const params = options?.params ?? [];
        if (/WITH bumped/.test(sql)) {
            const current = (hits.get(at(params[0], params[1])) ?? 0) + 1;
            hits.set(at(params[0], params[1]), current);
            return [{ current, previous: hits.get(at(params[0], params[3])) ?? 0 }];
        }
        if (/^UPDATE/.test(sql.trim())) {
            hits.set(at(params[0], params[1]), Math.max(0, (hits.get(at(params[0], params[1])) ?? 0) - 1));
        }
        return [];
    };
}

const stores: [string, (now: () => number) => RateLimitStore][] = [
    ["memory", (now) => new MemoryRateLimitStore(60_000, now)],
    ["SQL", (now) => {
        const store = createSqlRateLimitStore(fakeDataDriver({ admin: { executeSql: bucketTable() } }), { now });
        if (!store) throw new Error("no store");
        return store;
    }]
];

describe.each(stores)("the %s store", (_name, open) => {
    let clock = 0;
    let store: RateLimitStore;
    beforeEach(() => { clock = 0; store = open(() => clock); });
    afterEach(() => store.dispose?.());

    const WINDOW = 900_000;
    const spend = async (limit: number, count = limit): Promise<void> => {
        for (let i = 0; i < count; i++) expect((await store.hit("k", WINDOW, limit)).allowed).toBe(true);
    };

    it.each([
        ["at the start of a window", 0],
        ["in the middle of one", WINDOW / 2],
        ["at its last millisecond", WINDOW - 1]
    ])("lets a caller in after the wait it was told, having spent its limit %s", async (_when, start) => {
        clock = WINDOW * 100 + start;
        await spend(50);
        const refused = await store.hit("k", WINDOW, 50);
        expect(refused.allowed).toBe(false);
        clock += refused.retryAfterMs;
        expect((await store.hit("k", WINDOW, 50)).allowed).toBe(true);
    });

    it("lets a caller in after the wait, when the key holds more hits than this limit allows", async () => {
        clock = WINDOW * 100;
        for (let i = 0; i < 20; i++) {
            await spend(300, 1);
            clock += 1_000;
        }
        const refused = await store.hit("k", WINDOW, 5);
        expect(refused.allowed).toBe(false);
        clock += refused.retryAfterMs;
        expect((await store.hit("k", WINDOW, 5)).allowed).toBe(true);
    });

    it("names a wait when the limit is 0, which lets nobody in", async () => {
        expect(await store.hit("k", WINDOW, 0)).toEqual({ allowed: false, remaining: 0, retryAfterMs: WINDOW });
    });

    it("never tells a caller a wait that is not enough, nor one longer than two windows", async () => {
        // Deterministic, so a failure is one run away.
        let seed = 11;
        const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
        for (let round = 0; round < 300; round++) {
            const key = `r${round}`;
            const windowMs = 1 + Math.floor(random() * 5_000);
            const limits = [1 + Math.floor(random() * 12), 1 + Math.floor(random() * 12)];
            clock = 1_000_000 + Math.floor(random() * 10_000);
            for (let i = 0; i < 40; i++) {
                const limit = limits[random() < 0.8 ? 0 : 1];
                const decision = await store.hit(key, windowMs, limit);
                if (!decision.allowed) {
                    expect(decision.retryAfterMs).toBeGreaterThan(0);
                    expect(decision.retryAfterMs).toBeLessThanOrEqual(2 * windowMs);
                    clock += decision.retryAfterMs;
                    expect([round, i, (await store.hit(key, windowMs, limit)).allowed]).toEqual([round, i, true]);
                }
                clock += Math.floor(random() * windowMs / 6);
            }
        }
    });
});

it("the memory store names a wait that is enough after the clock stepped back", async () => {
    let clock = 10_000;
    const store = new MemoryRateLimitStore(60_000, () => clock);
    for (const at of [10_000, 10_300, 9_500, 9_600, 10_100]) {
        clock = at;
        await store.hit("k", 1_000, 10);
    }
    const refused = await store.hit("k", 1_000, 3);
    expect(refused.allowed).toBe(false);
    clock += refused.retryAfterMs;
    expect((await store.hit("k", 1_000, 3)).allowed).toBe(true);
    store.dispose();
});

it("does not make a caller wait out the window when only the fading one holds it back", async () => {
    let clock = 900_000 * 100 + 899_999;
    const store = createSqlRateLimitStore(fakeDataDriver({ admin: { executeSql: bucketTable() } }), { now: () => clock });
    for (let i = 0; i < 50; i++) await store?.hit("k", 900_000, 50);
    clock += 1;
    // Fifty hits fade over 900 s: one leaves every 18.
    expect((await store?.hit("k", 900_000, 50))?.retryAfterMs).toBe(18_000);
    store?.dispose?.();
});
