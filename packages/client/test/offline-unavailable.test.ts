import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { MemoryOfflineStore } from "../src/offline-store";
import { busy, inProgress, offlineWorld } from "./support/offline-world";

/** A server that is not there to judge a write has said nothing about it. */
describe("a queued write while the server is unavailable", () => {
    beforeEach(() => { jest.useFakeTimers({ now: 1_800_000_000_000 }); });
    afterEach(() => { jest.useRealTimers(); });

    it.each([408, 425, 429, 502, 503, 504])("%d: is kept for as long as it lasts, and through every reload", async (status) => {
        const world = offlineWorld();
        const store = new MemoryOfflineStore();
        const told: Error[] = [];
        const open = () => world.tab({ store, onSyncError: (error) => told.push(error) });
        let tab = open();
        world.state.online = false;
        await tab.table("posts").create({ title: "typed" });
        world.state.online = true;
        world.state.fault = ({ op }) => op === "create" ? busy(status) : undefined;

        for (let visit = 0; visit < 8; visit++) {
            tab.offline.dispose();
            tab = open();
            await tab.offline.sync();
            await jest.advanceTimersByTimeAsync(5 * 60_000);
        }
        const [{ attempts, lastError }] = await tab.offline.api.pending();
        expect({ attempts, lastError }).toEqual({ attempts: undefined, lastError: "Slow down" });
        expect(told).toEqual([]);

        world.state.fault = undefined;
        await jest.advanceTimersByTimeAsync(75_000);
        expect(world.rows("posts").size).toBe(1);
        tab.offline.dispose();
    });

    it("is not asked for more than about once a minute", async () => {
        const world = offlineWorld();
        const { offline, table } = world.tab();
        world.state.online = false;
        await table("posts").create({ title: "typed" });
        world.state.online = true;
        world.state.fault = ({ op }) => op === "create" ? busy(503) : undefined;
        await offline.sync();
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        world.requests.length = 0;
        await jest.advanceTimersByTimeAsync(60 * 60_000);
        expect(world.requests.length).toBeGreaterThan(45);
        expect(world.requests.length).toBeLessThan(80);
        offline.dispose();
    });

    it("is kept while the database takes no write from anyone, as during a failover", async () => {
        const world = offlineWorld();
        const told: Error[] = [];
        const { offline, table } = world.tab({ syncIntervalMs: 0, onSyncError: (error) => told.push(error) });
        world.rows("posts").set("p1", { id: "p1", title: "old" });
        await table("posts").find();
        world.state.online = false;
        await table("posts").create({ title: "typed" });
        await table("posts").update("p1", { title: "edited" });
        world.state.online = true;
        world.state.fault = ({ op }) => op.startsWith("find")
            ? undefined
            : new CorabaseApiError("accepts no writes", { status: 409, code: "READ_ONLY_TRANSACTION" });
        for (let i = 0; i < 12; i++) await offline.sync();
        expect(told).toEqual([]);
        world.state.fault = undefined;
        expect(await offline.sync()).toEqual({ flushed: 2, remaining: 0 });
        offline.dispose();
    });

    it("is kept however long the server is at an earlier sending of it", async () => {
        const world = offlineWorld();
        const told: Error[] = [];
        const { offline, table } = world.tab({ syncIntervalMs: 0, onSyncError: (error) => told.push(error) });
        world.state.online = false;
        await table("posts").create({ title: "typed" });
        world.state.online = true;
        world.state.fault = ({ op }) => op === "create" ? inProgress() : undefined;
        for (let i = 0; i < 30; i++) await offline.sync();
        expect(told).toEqual([]);
        world.state.fault = undefined;
        await offline.sync();
        expect(world.rows("posts").size).toBe(1);
        offline.dispose();
    });
});
