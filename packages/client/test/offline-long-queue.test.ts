import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDBOfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { connectTabs, offlineWorld } from "./support/offline-world";

/**
 * Each write read the whole queue back from the database, so a save took
 * longer the more was waiting: a tenth of a second at five thousand.
 */
let disconnect: () => void;
beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    disconnect = connectTabs();
    setNavigatorOnLine(false);
});
afterEach(() => {
    disconnect();
    restoreNavigator();
    jest.restoreAllMocks();
});

/** How many queued writes are read from the database from here on. */
function countReads(): () => number {
    const reads: IDBRequest<unknown[]>[] = [];
    const { getAll } = IDBObjectStore.prototype;
    jest.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(function (this: IDBObjectStore, ...query) {
        const request = getAll.apply(this, query);
        if (this.name === "queue") reads.push(request);
        return request;
    });
    return () => reads.reduce((n, { result }) => n + result.length, 0);
}

it("a write reads the last queued one, not all of them", async () => {
    const { offline, table } = offlineWorld().tab({ store: new IndexedDBOfflineStore(), syncIntervalMs: 0 });
    const posts = table("posts");
    for (let i = 0; i < 60; i++) await posts.create({ title: `t${i}` });
    const read = countReads();
    const { id } = await posts.create({ title: "new" });
    await posts.update(String(id), { title: "edited" });
    await posts.delete("somebody else's");
    expect(read()).toBe(3);
    expect(await offline.api.pending()).toHaveLength(62);
    offline.dispose();
});

it("a write still sees what another tab has queued, sent or taken out since", async () => {
    const world = offlineWorld();
    const open = () => world.tab({ store: new IndexedDBOfflineStore(), crossTab: true, syncIntervalMs: 0 });
    const [a, b] = [open(), open()];
    const store = new IndexedDBOfflineStore();
    await a.table("posts").create({ title: "first" }, "r1");
    await b.table("posts").create({ title: "second" }, "r2");
    await a.table("posts").update("r2", { note: "joins it" });
    const queued = async () => (await store.listQueue("anon|")).map(({ type, data }) => [type, data]);
    expect(await queued()).toEqual([
        ["create", { id: "r1", title: "first" }],
        ["create", { id: "r2", title: "second", note: "joins it" }]
    ]);

    // Sent by a tab that has not said so: the next edit is a write of its own.
    const [, last] = await store.listQueue("anon|");
    await store.enqueue(`anon|${last.mutationId}`, { ...last, sent: { idempotencyKey: last.mutationId } });
    await b.table("posts").update("r2", { note: "after it" });
    expect((await queued()).at(-1)).toEqual(["update", { note: "after it" }]);

    // Taken out by a tab that has not said so: it does not come back.
    await store.dequeue(`anon|${last.mutationId}`);
    await a.table("posts").create({ title: "third" }, "r3");
    expect((await queued()).map(([type]) => type)).toEqual(["create", "update", "create"]);
    a.offline.dispose();
    b.offline.dispose();
});
