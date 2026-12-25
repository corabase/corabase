import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";

/** The browser's database fails for a moment while the queue is read or changed: no write is forgotten or overtaken. */
beforeEach(() => {
    setNavigatorOnLine(true);
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    restoreNavigator();
});

const lost = () => new DOMException("Connection to Indexed Database server lost", "UnknownError");

it.each([1, 6])("edits merged into one that is refused are taken apart in their place, after %d failures to store that", async (failures) => {
    const disconnect = connectTabs();
    let left = 0;
    class Disk extends MemoryOfflineStore {
        override enqueue: OfflineStore["enqueue"] = async (key, write) => {
            // One of the edits, on its own again.
            if (/:0+\d$/.test(key) && left-- > 0) throw lost();
            return super.enqueue(key, write);
        };
    }
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const refusals: unknown[] = [];
    const store = new Disk();
    const { offline, table } = world.tab({ store, crossTab: true, onSyncError: (_error, write) => refusals.push(write.data) });
    const [posts, notes] = [table("posts"), table("notes")];
    await posts.find();
    setNavigatorOnLine(false);
    await posts.update("p1", { title: "First" });
    await posts.update("p1", { bad: 1 });
    // Something between, so that the last edit is a write of its own.
    await notes.create({ title: "Between" });
    await posts.update("p1", { title: "Last" });
    expect((await offline.api.pending()).map((write) => write.collection)).toEqual(["posts", "notes", "posts"]);
    world.state.fault = ({ data }) => (JSON.stringify(data ?? null).includes("bad") ? refused() : undefined);
    left = failures;
    setNavigatorOnLine(true);
    void offline.sync().catch(() => undefined);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(world.rows("posts").get("p1")).toMatchObject({ title: "Last" });
    expect(refusals).toEqual([{ bad: 1 }]);
    expect(await offline.api.pending()).toEqual([]);
    expect(await store.listQueue("")).toEqual([]);
    offline.dispose();
    disconnect();
});

it("a queue that could not be read when the app was opened is sent once it can", async () => {
    let broken = false;
    class Disk extends MemoryOfflineStore {
        override listQueue: OfflineStore["listQueue"] = async (prefix) => {
            if (broken) throw lost();
            return super.listQueue(prefix);
        };
    }
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const first = world.tab({ store });
    await first.table("posts").find();
    setNavigatorOnLine(false);
    await first.table("posts").update("p1", { title: "Mine" });
    first.offline.dispose();

    setNavigatorOnLine(true);
    broken = true;
    const next = world.tab({ store });
    void next.offline.api.pending();
    await jest.advanceTimersByTimeAsync(2_000);
    broken = false;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(world.rows("posts").get("p1")).toMatchObject({ title: "Mine" });
    expect(next.offline.api.status().pending).toBe(0);
    next.offline.dispose();
});
