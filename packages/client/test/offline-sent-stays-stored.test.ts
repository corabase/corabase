import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { offlineWorld } from "./support/offline-world";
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
