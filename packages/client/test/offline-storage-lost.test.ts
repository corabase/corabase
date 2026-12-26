import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { IDBObjectStore as FakeObjectStore } from "fake-indexeddb";
import { IndexedDBOfflineStore, type PendingMutation } from "../src/offline-store";
import { restoreNavigator } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

const mutation = (seq: number): PendingMutation =>
    ({ mutationId: `m${seq}`, collection: "posts", type: "create", id: `p${seq}`, data: { id: `p${seq}` }, queuedAt: 1 });

/** What a browser does to a database under an open page, WebKit above all. */
describe("the offline database is lost under an open page", () => {
    const erase = () => new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase("rebase-offline");
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });

    afterEach(async () => {
        restoreNavigator();
        await erase();
    });

    /** Site data cleared, evicted for its room, or a private window's database process gone. */
    it("a queued write the page still shows as pending is sent", async () => {
        const world = offlineWorld();
        const { offline, table } = world.tab({ store: new IndexedDBOfflineStore(), crossTab: false, syncIntervalMs: 0 });
        await table("posts").find();
        world.state.online = false;
        await table("posts").create({ title: "before" });
        await erase();
        await table("posts").create({ title: "after" });
        expect((await offline.api.pending()).map((op) => op.data)).toMatchObject([{ title: "before" }, { title: "after" }]);

        await erase();
        world.state.online = true;
        expect(await offline.sync()).toEqual({ flushed: 2, remaining: 0 });
        expect([...world.rows("posts").values()].map((row) => row.title)).toEqual(["before", "after"]);

        // Sent is sent: it does not come back.
        await erase();
        expect(await offline.sync()).toEqual({ flushed: 0, remaining: 0 });
        offline.dispose();
    });

    it("a queue the page holds goes with it to memory when the database does not open again", async () => {
        const warned = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const world = offlineWorld();
        const { offline, table } = world.tab({ store: new IndexedDBOfflineStore(), crossTab: false, syncIntervalMs: 0 });
        await table("posts").find();
        world.state.online = false;
        await table("posts").create({ title: "before" });
        await erase();
        const silent = jest.spyOn(indexedDB, "open").mockImplementation(() => Object.create(null));
        try {
            await table("posts").create({ title: "after" });
            world.state.online = true;
            expect(await offline.sync()).toEqual({ flushed: 2, remaining: 0 });
            expect([...world.rows("posts").values()].map((row) => row.title)).toEqual(["before", "after"]);
            expect(warned).toHaveBeenCalledTimes(1);
        } finally {
            silent.mockRestore();
            warned.mockRestore();
            offline.dispose();
        }
    }, 15_000);

    /** The connection goes as `request` is made, as when WebKit's database process does. */
    function lost<T extends IDBRequest>(request: T, transaction: IDBTransaction): T {
        const error = new DOMException("Connection to Indexed Database server lost. Refresh the page to try again", "UnknownError");
        for (const failed of [request, transaction]) Object.defineProperty(failed, "error", { get: () => error, set: () => undefined });
        transaction.abort();
        return request;
    }
    const { getAll, put, add } = FakeObjectStore.prototype;
    afterEach(() => { Object.assign(FakeObjectStore.prototype, { getAll, put }); });
    function loseConnectionReading(): void {
        FakeObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["getAll"]>) {
            FakeObjectStore.prototype.getAll = getAll;
            return lost(this.getAll(...args), this.transaction);
        };
    }
    function loseConnectionWriting(): void {
        FakeObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
            FakeObjectStore.prototype.put = put;
            return lost(this.put(...args), this.transaction);
        };
    }

    it("a write to the queue is made again when the connection went under it, as it was decided", async () => {
        const store = new IndexedDBOfflineStore();
        await store.enqueue("s|m1", mutation(1));
        for (const [lose, seq] of [[loseConnectionReading, 2], [loseConnectionWriting, 3]] as const) {
            lose();
            const decide = jest.fn((entries: PendingMutation[]) => ({ put: [{ key: `s|m${seq}`, mutation: mutation(seq) }], result: entries.length }));
            expect(await store.changeQueue("s|", undefined, decide)).toBe(seq - 1);
            expect(decide).toHaveBeenCalledTimes(1);
        }
        expect((await store.listQueue("s|")).map((op) => op.id)).toEqual(["p1", "p2", "p3"]);

        loseConnectionReading();
        expect(await store.listQueue("s|")).toHaveLength(3);
    });

    it("a write there is no room for says so", async () => {
        const store = new IndexedDBOfflineStore();
        await store.enqueue("s|m1", mutation(1));
        // Out of room, like every request that fails: the name is on the request, and
        // on the transaction only once it is over.
        FakeObjectStore.prototype.put = function (this: IDBObjectStore) {
            return add.call(this, mutation(1), "s|m1");
        };
        const full = { name: "ConstraintError" };
        const entry = { value: 1, cachedAt: 1 };
        await expect(store.changeQueue("s|", undefined, () => ({ put: [{ key: "s|m2", mutation: mutation(2) }], result: undefined }))).rejects.toMatchObject(full);
        await expect(store.setCacheMany([{ key: "a", entry }, { key: "b", entry }])).rejects.toMatchObject(full);
    });
});
