import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld } from "./support/offline-world";
import { MemoryOfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator, type Row } from "./support/offline-fake-server";
import type { LiveResult } from "../src/offline";

/**
 * A browser may fail to read its database for a moment and then have it again:
 * WebKit when it has stopped the database process under an app in the
 * background, Chrome while a process that crashed still holds the files. An
 * empty answer is not what such a read says.
 */
describe("a store that cannot be read for a moment", () => {
    beforeEach(() => setNavigatorOnLine(true));
    afterEach(() => restoreNavigator());
    const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
    const lost = () => new DOMException("Connection to Indexed Database server lost. Refresh the page to try again", "UnknownError");

    /** Makes the next `times` reads of `store` whose prefix has `part` fail. */
    function failReads(store: MemoryOfflineStore, times: number, part = "|") {
        const left = { queue: times, cache: times };
        const queue = store.listQueue.bind(store);
        const cache = store.listCacheEntries.bind(store);
        jest.spyOn(store, "listQueue").mockImplementation(async (prefix) => {
            if (prefix.includes(part) && left.queue-- > 0) throw lost();
            return queue(prefix);
        });
        jest.spyOn(store, "listCacheEntries").mockImplementation(async (prefix) => {
            if (prefix.includes(part) && left.cache-- > 0) throw lost();
            return cache(prefix);
        });
    }

    it("still sends what an earlier visit left in the queue, and says that it is pending", async () => {
        const world = offlineWorld();
        const store = new MemoryOfflineStore();
        setNavigatorOnLine(false);
        const before = world.tab({ store });
        await before.table("posts").create({ id: "p1", title: "Typed on the train" });
        before.offline.dispose();

        failReads(store, 1);
        const after = world.tab({ store });
        expect(await after.offline.api.pending()).toHaveLength(1);
        expect(after.offline.api.status().pending).toBe(1);
        setNavigatorOnLine(true);
        await after.offline.sync();
        expect(world.rows("posts").get("p1")).toMatchObject({ title: "Typed on the train" });
        after.offline.dispose();
    });

    it("still shows what it holds to a page opened offline", async () => {
        const world = offlineWorld();
        world.rows("posts").set("p1", { id: "p1", title: "One" });
        const store = new MemoryOfflineStore();
        const before = world.tab({ store });
        await before.table("posts").find();
        await settle(5);
        before.offline.dispose();

        setNavigatorOnLine(false);
        failReads(store, 1);
        const after = world.tab({ store });
        expect((await after.table("posts").find()).data).toEqual([{ id: "p1", title: "One" }]);
        after.offline.dispose();
    });

    it("leaves on screen what is there when another tab says it wrote something", async () => {
        const disconnect = connectTabs();
        try {
            const world = offlineWorld();
            world.rows("posts").set("p1", { id: "p1", title: "One" });
            const store = new MemoryOfflineStore();
            const mine = world.tab({ store, crossTab: true });
            const other = world.tab({ store, crossTab: true });
            const seen: LiveResult<Row>[] = [];
            const stop = mine.table("posts").observe!(undefined, (result) => { seen.push(result); });
            await settle();
            setNavigatorOnLine(false);
            failReads(store, 1_000, "|posts|");
            await other.table("posts").create({ id: "p2", title: "Two" });
            await settle(500);
            for (const { data } of seen) expect(data.map((row) => row.id)).toContain("p1");
            // And what it wrote is there once it can be read, though the tab says so only once.
            jest.restoreAllMocks();
            await settle(2_000);
            expect(seen.at(-1)?.data.map((row) => row.id)).toEqual(["p1", "p2"]);
            stop();
            mine.offline.dispose();
            other.offline.dispose();
        } finally {
            disconnect();
        }
    });
});
