import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";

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
