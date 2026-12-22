import { afterEach, describe, expect, it } from "@jest/globals";
import { offlineWorld } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";

/**
 * A write is queued first and its row stored after. A page closed between the
 * two, or a storage with no room for the row, leaves the write alone, and the
 * next page has to show it all the same: whoever does not see what they typed
 * types it again.
 */
class NoRoomForRows extends MemoryOfflineStore {
    full = false;
    private readonly store = this.setCache;
    override setCache: OfflineStore["setCache"] = async (key, entry) => {
        if (this.full) throw new DOMException("no room", "QuotaExceededError");
        return this.store.call(this, key, entry);
    };
}

describe("a queued write whose row was never stored", () => {
    afterEach(restoreNavigator);

    it.each([true, false])("is on screen in the next page (table opened before: %s)", async (openedBefore) => {
        const world = offlineWorld();
        world.rows("posts").set("p1", { id: "p1", title: "old" });
        world.rows("posts").set("p2", { id: "p2", title: "two" });
        const store = new NoRoomForRows();
        const first = world.tab({ store, syncIntervalMs: 0 });
        if (openedBefore) await first.table("posts").find();
        setNavigatorOnLine(false);
        store.full = true;
        await first.table("posts").create({ title: "typed" }, "n1");
        await first.table("posts").createMany([{ id: "n2", title: "typed too" }]);
        if (openedBefore) {
            await first.table("posts").update("p1", { title: "edited" });
            await first.table("posts").delete("p2");
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        first.offline.dispose();

        const { offline, table } = world.tab({ store, syncIntervalMs: 0 });
        const { data } = await table("posts").find();
        expect(Object.fromEntries(data.map((row) => [row.id, row.title]))).toEqual({
            n1: "typed",
            n2: "typed too",
            ...(openedBefore ? { p1: "edited" } : {})
        });
        expect(await table("posts").findById("n1")).toMatchObject({ title: "typed" });
        offline.dispose();
    });
});
