import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { FindParams } from "@corabase/types";
import { connectTabs, offlineWorld } from "./support/offline-world";
import { MemoryOfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator, type Row } from "./support/offline-fake-server";
import type { LiveResult, OfflineConfig } from "../src/offline";

/**
 * The caps of the local database (`maxCachedQueriesPerTable`,
 * `maxCachedRowsPerTable`) drop what was used longest ago: never what is on
 * screen, nor part of the answer just given.
 */
describe("the caps of the local database", () => {
    beforeEach(() => setNavigatorOnLine(true));
    afterEach(() => restoreNavigator());
    const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

    function worldOf(rows: number) {
        const world = offlineWorld();
        for (let i = 1; i <= rows; i++) world.rows("posts").set(`p${i}`, { id: `p${i}`, title: `Post ${i}`, n: i });
        return world;
    }
    function open(world: ReturnType<typeof offlineWorld>, config: OfflineConfig) {
        const tab = world.tab({ syncIntervalMs: 0, ...config });
        const posts = tab.table("posts");
        const watch = (params?: FindParams<Row>) => {
            const seen: LiveResult<Row>[] = [];
            const stop = posts.observe!(params, (result) => { seen.push(result); });
            return { seen, stop, ids: () => seen.at(-1)?.data.map((row) => row.id) };
        };
        return { ...tab, posts, watch };
    }

    describe("queries", () => {
        const main: FindParams<Row> = { orderBy: ["n", "asc"], limit: 2 };
        const searches = [1, 2, 3, 4, 5].map((n): FindParams<Row> => ({ where: { n: ["==", n] } }));

        it("keep the one just read again over those read before it", async () => {
            const { posts } = open(worldOf(6), { maxCachedQueriesPerTable: 3 });
            await posts.find(main);
            await posts.find(searches[0]);
            await posts.find(searches[1]);
            await posts.find(main);
            await posts.find(searches[2]);
            setNavigatorOnLine(false);
            // Only the server's own page says that there are more.
            expect((await posts.find(main)).meta).toMatchObject({ total: 6, hasMore: true });
        });

        it("keep the one last read before the page was reloaded", async () => {
            const world = worldOf(6);
            const store = new MemoryOfflineStore();
            const before = open(world, { store, maxCachedQueriesPerTable: 3 });
            await before.posts.find(searches[0]);
            await settle(5);
            await before.posts.find(searches[1]);
            await settle(5);
            await before.posts.find(main);
            before.offline.dispose();

            const after = open(world, { store, maxCachedQueriesPerTable: 3 });
            await after.posts.find(searches[2]);
            await after.posts.find(searches[3]);
            setNavigatorOnLine(false);
            expect((await after.posts.find(main)).meta).toMatchObject({ total: 6, hasMore: true });
        });

        it("keep the one on screen, however many others are read", async () => {
            const { posts, watch } = open(worldOf(6), { maxCachedQueriesPerTable: 2 });
            const list = watch(main);
            await settle();
            for (const search of searches) await posts.find(search);
            expect(list.seen.at(-1)).toMatchObject({ partial: false, meta: { total: 6, hasMore: true } });
            list.stop();
        });
    });

    describe("rows", () => {
        it("are all in the answer to a query longer than the cap", async () => {
            const { posts } = open(worldOf(8), { maxCachedRowsPerTable: 3 });
            expect((await posts.find({ limit: 8 })).data).toHaveLength(8);
            expect(await posts.findAll({ pageSize: 4 })).toHaveLength(8);
        });

        it("on screen stay there while a whole table is read past them", async () => {
            const { posts, watch } = open(worldOf(12), { maxCachedRowsPerTable: 5 });
            const list = watch({ orderBy: ["n", "asc"], limit: 3 });
            const record: unknown[] = [];
            const stop = posts.observeById!("p4", (row) => { record.push(row?.id); });
            await settle();
            expect(list.ids()).toEqual(["p1", "p2", "p3"]);

            for (let offset = 4; offset < 12; offset += 2) {
                await posts.find({ orderBy: ["n", "asc"], limit: 2, offset });
                await settle(3);
            }
            for (const result of list.seen) expect(result.data.map((row) => row.id)).toEqual(["p1", "p2", "p3"]);
            expect(new Set(record)).toEqual(new Set(["p4"]));
            list.stop();
            stop();
        });

        it("on screen stay there when another tab made room in the store they share", async () => {
            const disconnect = connectTabs();
            try {
                const world = worldOf(12);
                const store = new MemoryOfflineStore();
                const shared = { store, crossTab: true, maxCachedRowsPerTable: 5, maxCachedQueriesPerTable: 2 };
                const mine = open(world, shared);
                const list = mine.watch({ orderBy: ["n", "asc"], limit: 3 });
                await settle();
                const other = open(world, shared);
                for (let offset = 4; offset < 12; offset += 2) {
                    await other.posts.find({ orderBy: ["n", "asc"], limit: 2, offset });
                    await settle(3);
                }
                await other.posts.update("p12", { title: "Changed" });
                await settle();
                expect(list.ids()).toEqual(["p1", "p2", "p3"]);
                expect(list.seen.at(-1)).toMatchObject({ partial: false, meta: { total: 12 } });

                // One deleted over there does go.
                await other.posts.delete("p2");
                await settle();
                expect(list.ids()).toEqual(["p1", "p3"]);
                list.stop();
            } finally {
                disconnect();
            }
        });
    });
});
