import { describe, expect, it } from "@jest/globals";
import type { CorabaseApiError } from "@corabase/types";
import { offlineWorld, refused } from "./support/offline-world";
import { IndexedDBOfflineStore, MemoryOfflineStore, type OfflineStore, type PendingMutation } from "../src/offline-store";

/**
 * A refused write is taken out of the queue and out of sight, so the app has to
 * hear of it: at once, or from the next tab when this one closes in between.
 */

type Told = { error: CorabaseApiError; mutation: PendingMutation };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const never = () => new Promise<never>(() => {});

/** The browser's database, for a tab that is closed right after a write left the queue. */
class ClosingStore extends IndexedDBOfflineStore {
    constructor(private readonly disk: MemoryOfflineStore) { super(); }
    override getCache: OfflineStore["getCache"] = (key) => this.disk.getCache(key);
    override setCache: OfflineStore["setCache"] = (key, entry) => this.disk.setCache(key, entry);
    override deleteCache: OfflineStore["deleteCache"] = (keys) => this.disk.deleteCache(keys);
    override listCache: OfflineStore["listCache"] = (prefix) => this.disk.listCache(prefix);
    override listCacheEntries: OfflineStore["listCacheEntries"] = (prefix) => this.disk.listCacheEntries(prefix);
    override listQueue: OfflineStore["listQueue"] = (prefix) => this.disk.listQueue(prefix);
    override changeQueue: IndexedDBOfflineStore["changeQueue"] = async (prefix, keys, decide) => {
        let removes = false;
        const result = await this.disk.changeQueue(prefix, keys, (entries) => {
            const change = decide(entries);
            removes = (change.remove ?? []).length > 0;
            return change;
        });
        return removes ? never() : result;
    };
}

/** The same, for a store of the app's own, which takes writes out one at a time. */
class ClosingAppStore extends MemoryOfflineStore {
    constructor(private readonly disk: MemoryOfflineStore) { super(); }
    override listQueue: OfflineStore["listQueue"] = (prefix) => this.disk.listQueue(prefix);
    override enqueue: OfflineStore["enqueue"] = (key, mutation) => this.disk.enqueue(key, mutation);
    override dequeue: OfflineStore["dequeue"] = (key) => this.disk.dequeue(key).then(never);
}

async function closedWhileRefusing(scope?: string, Store: new (disk: MemoryOfflineStore) => OfflineStore = ClosingStore) {
    const world = offlineWorld();
    const disk = new MemoryOfflineStore();
    const first: Told[] = [];
    const closing = world.tab({
        store: new Store(disk),
        onSyncError: (error, mutation) => first.push({ error: error as CorabaseApiError, mutation })
    });
    if (scope) closing.offline.setScope(scope);
    const posts = closing.table("posts");
    world.state.online = false;
    const post = await posts.create({ title: "bad" });
    await posts.create({ title: "reply", parent: post.id });
    world.state.online = true;
    world.state.fault = ({ data }) => JSON.stringify(data ?? null).includes("bad") ? refused("No such field") : undefined;
    void closing.offline.sync();
    await tick();
    expect(first).toEqual([]);
    closing.offline.dispose();
    return { world, disk, post };
}

describe("a tab closed between dropping a refused write and saying so", () => {
    it("leaves it to the next one, with the writes discarded along with it", async () => {
        const { world, disk, post } = await closedWhileRefusing();
        const told: Told[] = [];
        const next = world.tab({ store: disk, onSyncError: (error, mutation) => told.push({ error: error as CorabaseApiError, mutation }) });
        // A page that only reads, and has nothing queued.
        await next.table("posts").find();
        await tick();

        expect(told.map(({ mutation }) => (mutation.data as { title: string }).title)).toEqual(["bad", "reply"]);
        expect(told[0].error).toMatchObject({ message: "No such field", status: 400, code: "BAD_REQUEST" });
        expect(told[0].mutation).toMatchObject({ type: "create", collection: "posts", id: post.id });
        expect(told[1].error).toMatchObject({ code: "DEPENDENCY_REJECTED", cause: { message: "No such field", status: 400 } });
        expect(await disk.listQueue("")).toEqual([]);

        // Once is enough.
        await next.offline.sync();
        expect(told).toHaveLength(2);
        next.offline.dispose();
    });

    it("leaves it to the next one in a store of the app's own", async () => {
        const { world, disk } = await closedWhileRefusing(undefined, ClosingAppStore);
        const told: unknown[] = [];
        const next = world.tab({ store: disk, onSyncError: (_, { data }) => told.push((data as { title: string }).title) });
        await next.table("posts").find();
        await tick();
        expect(new Set(told)).toEqual(new Set(["bad", "reply"]));
        expect(await disk.listQueue("")).toEqual([]);
        expect(world.rows("posts").size).toBe(0);
        next.offline.dispose();
    });

    it("leaves it to the user who made it, and not to another", async () => {
        const { world, disk } = await closedWhileRefusing("alice");
        const told: string[] = [];
        let user = "bob";
        const next = world.tab({ store: disk, onSyncError: () => told.push(user) });
        next.offline.setScope("bob");
        await tick();
        expect(told).toEqual([]);
        next.offline.setScope(user = "alice");
        await tick();
        expect(told).toEqual(["alice", "alice"]);
        next.offline.dispose();
    });

    it("is not a write of the queue's, for this version or an earlier one", async () => {
        const { world, disk } = await closedWhileRefusing("alice");
        expect(await disk.listQueue("alice|")).toEqual([]);
        const next = world.tab({ store: disk, syncIntervalMs: 0 });
        next.offline.setScope("alice");
        await tick();
        expect(await next.offline.api.pending()).toEqual([]);
        // With nobody to tell, it is kept for a page that has.
        expect(await disk.listQueue("")).toHaveLength(2);
        await next.offline.api.clear();
        expect(await disk.listQueue("")).toEqual([]);
        next.offline.dispose();
    });

    it("tells of a write refused as its user signed out once they are back", async () => {
        const world = offlineWorld();
        const told: string[] = [];
        const { offline, table, store } = world.tab({ onSyncError: (error) => told.push(error.message) });
        offline.setScope("alice");
        world.state.online = false;
        await table("posts").create({ title: "bad" });
        world.state.online = true;
        world.state.fault = () => refused("No such field");
        const dequeue = store.dequeue.bind(store);
        store.dequeue = async (key) => {
            await dequeue(key);
            store.dequeue = dequeue;
            offline.setScope(undefined);
        };
        await offline.sync();
        expect(told).toEqual([]);
        offline.setScope("alice");
        await tick();
        expect(told).toEqual(["No such field"]);
        offline.dispose();
    });
});
