import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { networkError, setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";

/**
 * A tab whose browser has no room to note that a write is being sent sends it
 * all the same. Another tab sees it as not sent, and merges the next edit of
 * the row into it: that edit is not what was sent, and stays queued.
 */
let disconnect: () => void;
beforeEach(() => {
    disconnect = connectTabs();
    setNavigatorOnLine(true);
    jest.useFakeTimers();
});
afterEach(() => {
    disconnect();
    jest.useRealTimers();
    restoreNavigator();
});

class Disk extends MemoryOfflineStore {
    full = false;
    override changeQueue: MemoryOfflineStore["changeQueue"] = (prefix, keys, decide, known) =>
        super.changeQueue(prefix, keys, (entries) => {
            const step = decide(entries);
            if (this.full && step.put?.length) throw new DOMException("full", "QuotaExceededError");
            return step;
        }, known);
    override enqueue: OfflineStore["enqueue"] = async (key, mutation) => {
        if (this.full) throw new DOMException("full", "QuotaExceededError");
        return super.enqueue(key, mutation);
    };
    override setCache: OfflineStore["setCache"] = async (key, entry) => {
        if (this.full) throw new DOMException("full", "QuotaExceededError");
        return super.setCache(key, entry);
    };
    override setCacheMany: MemoryOfflineStore["setCacheMany"] = async (entries) => {
        if (this.full) throw new DOMException("full", "QuotaExceededError");
        return super.setCacheMany(entries);
    };
}
const seconds = async (n: number) => { for (let i = 0; i < n * 10; i++) await jest.advanceTimersByTimeAsync(100); };

it.each([
    { what: "an edit", edits: [{ title: "Mine" }], refusal: false },
    { what: "two edits merged", edits: [{ title: "Mine" }, { size: 2 }], refusal: false },
    { what: "two edits merged, one of them refused", edits: [{ title: "Bad" }, { size: 2 }], refusal: true },
    { what: "a create", edits: [], refusal: false }
])("the next edit is not lost with $what another tab was sending", async ({ edits, refusal }) => {
    const world = offlineWorld();
    if (edits.length > 0) world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const told: unknown[] = [];
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (_error, write) => { told.push(write.data); } }));
    await Promise.all([mine, other].map(({ table }) => table("posts").find()));
    world.state.gate = async ({ data }) => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        if (JSON.stringify(data ?? null).includes("Bad")) throw refused();
    };

    setNavigatorOnLine(false);
    if (edits.length === 0) await mine.table("posts").create({ title: "Mine" }, "p1");
    for (const edit of edits) await mine.table("posts").update("p1", edit);
    await seconds(1);
    setNavigatorOnLine(true);
    store.full = true;
    void mine.offline.sync();
    await jest.advanceTimersByTimeAsync(500);
    store.full = false;
    await other.table("posts").update("p1", { note: "Typed meanwhile" });
    await seconds(60);

    expect(world.rows("posts").get("p1")).toEqual({
        id: "p1", title: refusal ? "One" : "Mine", note: "Typed meanwhile", ...(edits.length > 1 ? { size: 2 } : {})
    });
    expect(told).toEqual(refusal ? [expect.objectContaining({ title: "Bad" })] : []);
    for (const { offline } of [mine, other]) {
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    }
});

it("an edit made on top of a refused one goes with it, and the app is told of both", async () => {
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const told: unknown[] = [];
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (_error, write) => { told.push(write.data); } }));
    await Promise.all([mine, other].map(({ table }) => table("posts").find()));
    world.state.gate = async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        throw refused();
    };
    setNavigatorOnLine(false);
    await mine.table("posts").update("p1", { title: "Bad" });
    setNavigatorOnLine(true);
    store.full = true;
    void mine.offline.sync();
    await jest.advanceTimersByTimeAsync(500);
    store.full = false;
    await other.table("posts").update("p1", { note: "Typed meanwhile" });
    await seconds(60);
    expect(told).toEqual([expect.objectContaining({ title: "Bad" }), { note: "Typed meanwhile" }]);
    for (const { offline } of [mine, other]) offline.dispose();
});

it("a row another tab deletes while its create is being sent stays deleted", async () => {
    const world = offlineWorld();
    const store = new Disk();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0 }));
    await Promise.all([mine, other].map(({ table }) => table("posts").find()));
    world.state.gate = () => new Promise((resolve) => setTimeout(resolve, 1_000));
    setNavigatorOnLine(false);
    const row = await mine.table("posts").create({ title: "Mine" });
    await seconds(1);
    setNavigatorOnLine(true);
    store.full = true;
    void mine.offline.sync();
    await jest.advanceTimersByTimeAsync(500);
    store.full = false;
    await other.table("posts").delete(row!.id as string);
    await seconds(60);
    world.state.gate = undefined;
    expect([...world.rows("posts").values()]).toEqual([]);
    for (const { offline, table } of [mine, other]) {
        expect((await table("posts").find()).data).toEqual([]);
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    }
});

it.each([
    { what: "create", again: 0 }, { what: "create", again: 1 }, { what: "edit", again: 0 }, { what: "edit", again: 1 }
])("the next edit is not refused when the answer to the $what being sent is lost, and tab $again sends it again", async ({ what, again }) => {
    const world = offlineWorld();
    if (what === "edit") world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const told: unknown[] = [];
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (_error, write) => { told.push(write.data); } }));
    await Promise.all([mine, other].map(({ table }) => table("posts").find()));
    world.state.gate = () => new Promise((resolve) => setTimeout(resolve, 1_000));
    let writes = 0;
    world.state.fault = ({ op }) => (op === "create" || op === "update") && ++writes === 1 ? "lost" : undefined;
    setNavigatorOnLine(false);
    const id = what === "edit" ? "p1" : (await mine.table("posts").create({ title: "Mine" }))!.id as string;
    if (what === "edit") await mine.table("posts").update(id, { title: "Mine" });
    await seconds(1);
    setNavigatorOnLine(true);
    store.full = true;
    void mine.offline.sync();
    await jest.advanceTimersByTimeAsync(500);
    store.full = false;
    await other.table("posts").update(id, { note: "Typed meanwhile" });
    await seconds(5);
    void [mine, other][again].offline.sync();
    await seconds(60);
    expect(told).toEqual([]);
    expect(world.rows("posts").get(id)).toEqual({ id, title: "Mine", note: "Typed meanwhile" });
    for (const { offline } of [mine, other]) {
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    }
});

it.each([
    { what: "one queued before is sent under it", online: false },
    { what: "one made online does not overtake it", online: true }
])("a row's number is known to the other tabs with no room to store it: $what", async ({ online }) => {
    const world = offlineWorld({ serialIds: true });
    const store = new Disk();
    const told: unknown[] = [];
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (error) => { told.push(error.message); } }));
    await Promise.all([mine, other].map(({ table }) => table("posts").find()));
    setNavigatorOnLine(false);
    const row = await mine.table("posts").create({ title: "Mine" });
    // So that the edit is a write of its own.
    await mine.table("tags").create({ name: "New" });
    await seconds(1);
    await other.table("posts").update(row!.id as number, { title: "Edited", note: "Edited" });
    await seconds(1);

    // The create is stored, the connection goes, and the tab that knows the number is closed.
    store.full = true;
    world.state.fault = ({ op }) => op === "update" ? networkError() : undefined;
    setNavigatorOnLine(true);
    void mine.offline.sync();
    await seconds(1);
    mine.offline.dispose();
    store.full = false;
    world.state.fault = undefined;
    const [stored] = [...world.rows("posts").values()];
    const last = online ? other.table("posts").update(stored.id as number, { title: "Last" }) : undefined;
    void other.offline.sync();
    await seconds(60);
    await last;
    expect(told).toEqual([]);
    expect([...world.rows("posts").values()]).toEqual([{ id: stored.id, title: online ? "Last" : "Edited", note: "Edited" }]);
    expect(await other.offline.api.pending()).toEqual([]);
    other.offline.dispose();
});

it("a row's number is not lost with the only tab that knew it, on a disk that was full", async () => {
    const world = offlineWorld({ serialIds: true });
    const store = new Disk();
    const told: unknown[] = [];
    const open = () => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (error) => { told.push(error.message); } });
    const first = open();
    await first.table("posts").find();
    setNavigatorOnLine(false);
    const [edited, deleted] = [await first.table("posts").create({ title: "Mine" }), await first.table("posts").create({ title: "Deleted" })];
    await first.table("tags").create({ name: "New" });
    await first.table("posts").update(edited!.id as number, { title: "Edited" });
    await first.table("tags").create({ name: "Names it", post: deleted!.id });
    await first.table("posts").delete(deleted!.id as number);

    store.full = true;
    world.state.fault = ({ table, op }) => table === "tags" || op === "update" || op === "delete" ? networkError() : undefined;
    setNavigatorOnLine(true);
    void first.offline.sync();
    await seconds(1);
    expect(world.rows("posts").size).toBe(2);
    first.offline.dispose();
    store.full = false;
    world.state.fault = undefined;

    const next = open();
    void next.offline.sync();
    await seconds(60);
    expect(told).toEqual([]);
    expect([...world.rows("posts").values()].map(({ title }) => title)).toEqual(["Edited"]);
    expect([...world.rows("tags").values()].map(({ post }) => post)).toEqual([undefined, 2]);
    expect(await next.offline.api.pending()).toEqual([]);
    next.offline.dispose();
});

it("a create waits in the store only until its number can be stored", async () => {
    const world = offlineWorld({ serialIds: true });
    const store = new Disk();
    const { offline, table } = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
    await table("posts").find();
    setNavigatorOnLine(false);
    await table("posts").create({ title: "Mine" });
    store.full = true;
    setNavigatorOnLine(true);
    void offline.sync();
    await seconds(5);
    expect(await offline.api.pending()).toEqual([]);
    expect(await store.listQueue("")).toHaveLength(1);
    store.full = false;
    await seconds(60);
    expect(await store.listQueue("")).toEqual([]);
    expect(world.applied).toHaveLength(1);
    offline.dispose();
});
