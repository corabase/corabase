import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld } from "./support/offline-world";
import { MemoryOfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";
import type { LiveResult } from "../src/index";

/**
 * A browser whose storage fails cannot take a sent write out of the queue, and
 * the tab that sent it tries again until it can. The other tabs read the queue
 * in between, and hold on to the write as one still to be sent.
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
    failing = false;
    override dequeue: MemoryOfflineStore["dequeue"] = async (...args) => {
        if (this.failing) throw new DOMException("lost", "UnknownError");
        return super.dequeue(...args);
    };
    override setCache: MemoryOfflineStore["setCache"] = async (...args) => {
        if (this.failing) throw new DOMException("lost", "UnknownError");
        return super.setCache(...args);
    };
    override setCacheMany: MemoryOfflineStore["setCacheMany"] = async (...args) => {
        if (this.failing) throw new DOMException("lost", "UnknownError");
        return super.setCacheMany(...args);
    };
}

const seconds = async (n: number) => { for (let i = 0; i < n * 10; i++) await jest.advanceTimersByTimeAsync(100); };

it.each(["create", "update"] as const)("the other tab shows the server's row once a sent %s is out of the queue", async (kind) => {
    const world = offlineWorld({ columns: { posts: ["title", "state"] } });
    if (kind === "update") world.rows("posts").set("p1", { id: "p1", title: "Old", state: null });
    const store = new Disk();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true, syncIntervalMs: 0 }));
    let shown: LiveResult<Record<string, unknown>> | undefined;
    other.table("posts").observe!(undefined, (result) => { shown = result; });
    await mine.table("posts").find();
    await seconds(1);

    setNavigatorOnLine(false);
    if (kind === "create") await mine.table("posts").create({ title: "Mine" }, "p1");
    else await mine.table("posts").update("p1", { title: "Mine" });
    await seconds(1);
    expect(shown?.data).toMatchObject([{ id: "p1", title: "Mine" }]);

    world.state.answerGate = async ({ op }) => { if (op === kind) store.failing = true; };
    setNavigatorOnLine(true);
    await mine.offline.sync();
    await seconds(1);
    // Somebody else's edit, read while the write is still in the queue on disk.
    world.rows("posts").set("p1", { id: "p1", title: "Theirs", state: "done" });
    await other.table("posts").find();
    store.failing = false;
    await seconds(60);

    expect(await store.listQueue("")).toEqual([]);
    expect(world.applied).toHaveLength(1);
    expect(shown?.data).toEqual([{ id: "p1", title: "Theirs", state: "done" }]);
    expect(other.offline.api.status().pending).toBe(0);
    for (const { offline } of [mine, other]) offline.dispose();
});
