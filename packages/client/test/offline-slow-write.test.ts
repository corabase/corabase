/**
 * A write the database had no time, or no lock, for. It says so with a 503, as
 * a server that is down does, and may say it every time: that write is kept,
 * and must not keep the others from being sent.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

const CODES = ["DATABASE_STATEMENT_TIMEOUT", "DATABASE_LOCK_TIMEOUT", "DATABASE_DEADLOCK", "DATABASE_SERIALIZATION_FAILURE"];
const noTurn = (code = CODES[0]) => new CorabaseApiError("The database stopped this", { status: 503, code });

function setUp(rows: string[] = []) {
    const world = offlineWorld();
    for (const id of rows) world.rows("posts").set(id, { id, title: "old" });
    const told: string[] = [];
    const tab = world.tab({ syncIntervalMs: 0, maxRetries: 2, onSyncError: (error) => told.push(error.message) });
    let tries = 0;
    return {
        world, told, ...tab,
        /** Answers this way whenever what is sent names one of `words`, and counts. */
        slow: (words: string[], code?: string) => {
            // Not its key, which is random and may spell one.
            world.state.fault = ({ key: _, ...request }) => {
                if (request.op.startsWith("find") || !words.some((word) => JSON.stringify(request).includes(word))) return undefined;
                tries++;
                return noTurn(code);
            };
        },
        /** How many of them were sent by one sync. */
        sync: async () => {
            tries = 0;
            await tab.offline.sync();
            return tries;
        }
    };
}

describe("a queued write the database never has the time, or the lock, for", () => {
    afterEach(restoreNavigator);

    it.each(CODES)("%s: is kept, and holds up nothing but what depends on it", async (code) => {
        const { world, told, offline, table, slow, sync } = setUp(["p1"]);
        await table("posts").find();
        setNavigatorOnLine(false);
        await table("posts").create({ title: "slow" }, "p9");
        await table("posts").update("p9", { note: "on it" });
        await table("comments").create({ text: "names it", post_id: "p9" }, "c1");
        await table("posts").update("p1", { title: "new" });
        await table("notes").create({ text: "fine" }, "n1");
        setNavigatorOnLine(true);
        slow(["slow"], code);
        for (let i = 0; i < 12; i++) await sync();
        expect(told).toEqual([]);
        expect(world.rows("notes").size).toBe(1);
        expect(world.rows("posts").get("p1")).toMatchObject({ title: "new" });
        expect(world.rows("comments").size).toBe(0);
        expect(offline.api.status().lastError).toBe("The database stopped this");

        world.state.fault = undefined;
        await sync();
        expect(world.rows("posts").get("p9")).toMatchObject({ title: "slow", note: "on it" });
        expect(world.rows("comments").size).toBe(1);
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    });

    it("one among many typed offline, and sent together, does not keep the others", async () => {
        const { world, offline, table, slow, sync } = setUp();
        await table("posts").find();
        setNavigatorOnLine(false);
        for (const title of ["a", "slow", "b", "c"]) await table("posts").create({ title });
        setNavigatorOnLine(true);
        slow(["slow"]);
        for (let i = 0; i < 3; i++) await sync();
        expect([...world.rows("posts").values()].map((row) => row.title).sort()).toEqual(["a", "b", "c"]);
        expect(await offline.api.pending()).toHaveLength(1);
        offline.dispose();
    });

    it("several do not take every turn from those behind them", async () => {
        const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
        const { world, offline, table, slow, sync } = setUp(ids);
        await table("posts").find();
        setNavigatorOnLine(false);
        for (const id of ids) await table("posts").update(id, { title: id === "p7" ? "fine" : "slow" });
        setNavigatorOnLine(true);
        slow(["slow"]);
        for (let i = 0; i < 8; i++) await sync();
        expect(world.rows("posts").get("p7")).toMatchObject({ title: "fine" });

        // And come round again themselves, those at the end too.
        slow(["p0", "p1", "p2"]);
        for (let i = 0; i < 8; i++) await sync();
        expect(ids.filter((id) => world.rows("posts").get(id)?.title === "old")).toEqual(["p0", "p1", "p2"]);
        offline.dispose();
    });

    it("a database slow for everybody is tried a few times, not once for every write", async () => {
        const { told, offline, table, slow, sync } = setUp();
        setNavigatorOnLine(false);
        // With ids of the app's own, and with ones made here, which go in batches.
        for (let i = 0; i < 100; i++) await table(`table${Math.floor(i / 5)}`).create({ text: "typed" }, i % 10 < 5 ? `id-${i}` : undefined);
        setNavigatorOnLine(true);
        slow(["typed"]);
        for (let i = 0; i < 10; i++) expect(await sync()).toBeLessThanOrEqual(3);
        expect(told).toEqual([]);
        expect(await offline.api.pending()).toHaveLength(100);
        offline.dispose();
    });
});
