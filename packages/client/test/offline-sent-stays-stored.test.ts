import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";

/**
 * A write that was sent, and that the browser fails to take out of its
 * database. Left there, the next visit sends it again, days later and past the
 * time the server keeps its key for: over what others have written since.
 */
beforeEach(() => {
    setNavigatorOnLine(true);
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    restoreNavigator();
});

it.each([1, 5])("is not sent again by a later visit, after %d failed attempts to take it out", async (failures) => {
    let left = failures;
    class Disk extends MemoryOfflineStore {
        override dequeue: OfflineStore["dequeue"] = async (key) => {
            if (left-- > 0) throw new DOMException("Connection to Indexed Database server lost", "UnknownError");
            return super.dequeue(key);
        };
    }
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const first = world.tab({ store });
    await first.table("posts").find();
    setNavigatorOnLine(false);
    await first.table("posts").update("p1", { title: "Mine" });
    setNavigatorOnLine(true);
    await first.offline.sync();
    expect(await first.offline.api.pending()).toEqual([]);
    await jest.advanceTimersByTimeAsync(30_000);
    first.offline.dispose();

    world.forgetKeys();
    world.rows("posts").set("p1", { id: "p1", title: "A colleague's, later" });
    const next = world.tab({ store });
    expect(await next.offline.api.pending()).toEqual([]);
    await next.offline.sync();
    expect(world.rows("posts").get("p1")).toEqual({ id: "p1", title: "A colleague's, later" });
    next.offline.dispose();
});

it("is not counted as waiting once it is out, though another tab had it read back", async () => {
    const disconnect = connectTabs();
    let broken = false;
    class Disk extends MemoryOfflineStore {
        override dequeue: OfflineStore["dequeue"] = async (key) => {
            if (broken) throw new DOMException("Connection to Indexed Database server lost", "UnknownError");
            return super.dequeue(key);
        };
    }
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0 }));
    await mine.table("posts").find();
    setNavigatorOnLine(false);
    await mine.table("posts").update("p1", { title: "Mine" });
    setNavigatorOnLine(true);
    broken = true;
    await mine.offline.sync();
    setNavigatorOnLine(false);
    const written = other.table("notes").create({ title: "Two" });
    await jest.advanceTimersByTimeAsync(100);
    await written;
    broken = false;
    await jest.advanceTimersByTimeAsync(30_000);
    expect((await mine.offline.api.pending()).map((write) => write.collection)).toEqual(["notes"]);
    expect(mine.offline.api.status().pending).toBe(1);
    mine.offline.dispose();
    other.offline.dispose();
    disconnect();
});

it.each([false, true])("is not sent again, nor its refusal told again, while it cannot be taken out, however often the queue is read (other tabs: %s)", async (crossTab) => {
    const disconnect = connectTabs();
    let broken = false;
    class Disk extends MemoryOfflineStore {
        override dequeue: OfflineStore["dequeue"] = async (key) => {
            if (broken) throw new DOMException("Connection to Indexed Database server lost", "UnknownError");
            return super.dequeue(key);
        };
    }
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new Disk();
    const refusals: unknown[] = [];
    const { offline, table } = world.tab({ store, crossTab, onSyncError: (_error, write) => refusals.push(write.data) });
    const posts = table("posts");
    await posts.find();
    setNavigatorOnLine(false);
    await posts.update("p1", { title: "Mine" });
    await table("notes").create({ bad: 1 }, "n1");
    world.state.fault = ({ data }) => (JSON.stringify(data ?? null).includes("bad") ? refused() : undefined);
    broken = true;
    setNavigatorOnLine(true);
    await offline.sync();
    // Past the day the server keeps a key for.
    world.forgetKeys();
    world.rows("posts").set("p1", { id: "p1", title: "A colleague's, later" });
    await offline.sync();
    await posts.update("p1", { done: true });
    await offline.sync();
    expect(world.rows("posts").get("p1")).toEqual({ id: "p1", title: "A colleague's, later", done: true });
    expect(world.writes().filter((write) => write.includes("notes"))).toHaveLength(1);
    expect(refusals).toHaveLength(1);
    expect(await offline.api.pending()).toEqual([]);

    broken = false;
    await jest.advanceTimersByTimeAsync(120_000);
    await offline.sync();
    expect(await store.listQueue("")).toEqual([]);
    offline.dispose();
    disconnect();
});
