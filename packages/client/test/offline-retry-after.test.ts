import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { offlineWorld } from "./support/offline-world";

/**
 * A server that limits how often it is written to says when to come back.
 * Asked again before that, it can only repeat itself.
 */
describe("a queued write the server says to send later", () => {
    const START = 1_800_000_000_000;
    beforeEach(() => { jest.useFakeTimers({ now: START }); });
    afterEach(() => { jest.useRealTimers(); });

    /** `limit` writes a minute, and a `Retry-After` for the rest. */
    function limited(limit: number) {
        const world = offlineWorld();
        let window = -1;
        let used = 0;
        world.state.fault = ({ op }) => {
            if (op.startsWith("find")) return undefined;
            const now = Math.floor(Date.now() / 60_000);
            if (now !== window) [window, used] = [now, 0];
            if (++used <= limit) return undefined;
            const retryAfterSeconds = Math.ceil(((window + 1) * 60_000 - Date.now()) / 1_000);
            return new CorabaseApiError("Too many requests", { status: 429, code: "RATE_LIMITED", retryAfterSeconds });
        };
        const told: string[] = [];
        const { offline, table } = world.tab({ onSyncError: (error) => told.push(error.message) });
        return { world, told, offline, posts: table("posts") };
    }

    async function queued(n: number, limit: number) {
        const all = limited(limit);
        all.world.state.online = false;
        for (let i = 0; i < n; i++) await all.posts.create({ title: `t${i}` });
        all.world.requests.length = 0;
        all.world.state.online = true;
        return all;
    }

    it("waits as long as it says, and loses none of a long queue", async () => {
        const { world, told, offline } = await queued(12, 5);
        await offline.sync();
        for (let i = 0; i < 40; i++) await jest.advanceTimersByTimeAsync(5_000);
        expect(told).toEqual([]);
        expect([...world.rows("posts").values()].map((row) => row.title)).toEqual(Array.from({ length: 12 }, (_, i) => `t${i}`));
        // One refusal a minute, not one every second or two.
        expect(world.requests.length).toBeLessThanOrEqual(15);
        offline.dispose();
    });

    it("is asked for again no sooner after a refusal than it says", async () => {
        const { world, told, offline } = await queued(1, 0);
        await offline.sync();
        world.requests.length = 0;
        await jest.advanceTimersByTimeAsync(59_000);
        expect(world.requests).toEqual([]);
        await jest.advanceTimersByTimeAsync(11_000);
        expect(world.requests).toHaveLength(1);
        expect(told).toEqual([]);
        offline.dispose();
    });
});
