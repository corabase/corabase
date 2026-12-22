import { afterEach, describe, expect, it } from "@jest/globals";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

/**
 * The server remembers a write's key for a day. A laptop closed on a queued
 * batch whose answer was lost, and opened after the weekend, sends it again to
 * a server that has the rows and not the key.
 */
describe("a queued createMany refused for a row that is there", () => {
    afterEach(restoreNavigator);

    async function queued(rows: { id?: string; title: string }[]) {
        const world = offlineWorld();
        const told: string[] = [];
        const { offline, table } = world.tab({ syncIntervalMs: 0, onSyncError: (error) => told.push(error.message) });
        setNavigatorOnLine(false);
        await table("posts").createMany(rows);
        setNavigatorOnLine(true);
        const answerLostADayAgo = async () => {
            world.state.fault = ({ op }) => op === "createMany" ? "lost" : undefined;
            await offline.sync();
            world.state.fault = undefined;
            world.forgetKeys();
            expect(world.rows("posts").size).toBe(rows.length);
            expect(await offline.api.pending()).toHaveLength(1);
        };
        const shown = async () => (await table("posts").find()).data.map((row) => row.title);
        return { world, told, offline, shown, answerLostADayAgo };
    }

    it("is done when that row has an id made for this batch", async () => {
        const { told, offline, shown, answerLostADayAgo } = await queued([{ id: "mine", title: "a" }, { title: "b" }]);
        await answerLostADayAgo();
        expect(await offline.sync()).toEqual({ flushed: 1, remaining: 0 });
        expect(told).toEqual([]);
        expect(await shown()).toEqual(["a", "b"]);
        offline.dispose();
    });

    it("is refused when somebody else's row stands in its way", async () => {
        const { world, told, offline } = await queued([{ title: "a" }, { id: "taken", title: "b" }]);
        world.rows("posts").set("taken", { id: "taken", title: "somebody else's" });
        await offline.sync();
        expect(told).toEqual(["Duplicate key"]);
        expect([...world.rows("posts").keys()]).toEqual(["taken"]);
        offline.dispose();
    });

    it("is refused when no id says whose the rows are", async () => {
        const { told, offline, answerLostADayAgo } = await queued([{ id: "mine", title: "a" }]);
        await answerLostADayAgo();
        await offline.sync();
        expect(told).toEqual(["Duplicate key"]);
        offline.dispose();
    });
});
