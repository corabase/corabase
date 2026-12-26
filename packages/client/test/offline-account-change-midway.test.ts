import { afterEach, describe, expect, it } from "@jest/globals";
import { offlineWorld } from "./support/offline-world";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import type { TableClient } from "../src/table";
import type { Row } from "./support/offline-fake-server";

/**
 * A replay waits on the store right before it sends, and the account can change
 * in that wait. What Alice queued must not go out with Bob's token.
 */

/** A store of the app's own, slow enough for something to happen in the meantime. */
class SlowQueue extends MemoryOfflineStore {
    meanwhile: (() => void) | undefined;
    override listQueue: OfflineStore["listQueue"] = async (prefix) => {
        const entries = await super.listQueue(prefix);
        // The second reading of a replay is the one that takes the write to send it.
        if (entries.length > 0 && ++this.readings === 2) this.meanwhile?.();
        return entries;
    };
    readings = 0;
}

const WRITES: [string, (posts: TableClient<Row>) => Promise<unknown>][] = [
    ["a create", (posts) => posts.create({ title: "new" })],
    ["a createMany", (posts) => posts.createMany([{ title: "new" }])],
    ["an update", (posts) => posts.update("p1", { title: "mine" })],
    ["an updateMany", (posts) => posts.updateMany([{ id: "p1", data: { title: "mine" } }])],
    ["a delete", (posts) => posts.delete("p1")],
    ["a deleteMany", (posts) => posts.deleteMany(["p1"])]
];

describe("another account signs in as the queue is about to send", () => {
    it.each(WRITES)("%s stays with its author", async (_name, write) => {
        const world = offlineWorld();
        world.rows("posts").set("p1", { id: "p1", title: "old" });
        const store = new SlowQueue();
        const { offline, table } = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        offline.setScope("alice");
        world.state.online = false;
        await write(table("posts"));
        world.state.online = true;
        await offline.sync().catch(() => undefined);
        expect(world.applied).toHaveLength(1);
        world.applied.length = 0;
        world.requests.length = 0;
        await offline.api.clear();

        world.state.online = false;
        world.rows("posts").set("p1", { id: "p1", title: "old" });
        await write(table("posts"));
        world.state.online = true;
        world.requests.length = 0;
        store.readings = 0;
        store.meanwhile = () => {
            store.meanwhile = undefined;
            offline.setScope("bob");
        };
        await offline.sync();
        expect(store.meanwhile).toBeUndefined();
        expect(world.writes()).toEqual([]);
        expect(await store.listQueue("alice|")).toHaveLength(1);

        offline.setScope("alice");
        await offline.sync();
        expect(world.applied).toHaveLength(1);
        offline.dispose();
    });
});

describe("another account signs in while a replay waits for another tab's", () => {
    afterEach(() => { Reflect.deleteProperty(navigator, "locks"); });

    it("sends what that account queued only while holding its own lock", async () => {
        const world = offlineWorld();
        const store = new MemoryOfflineStore();
        const earlier = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        earlier.offline.setScope("bob");
        world.state.online = false;
        await earlier.table("posts").create({ title: "Bob's" });
        earlier.offline.dispose();
        world.state.online = true;

        let otherTabDone = () => {};
        const otherTab = new Promise<void>((resolve) => { otherTabDone = resolve; });
        const held = new Set<string>();
        const locks = {
            request: async <T>(name: string, run: () => Promise<T>): Promise<T> => {
                if (name.endsWith(":alice")) await otherTab;
                held.add(name);
                try {
                    return await run();
                } finally {
                    held.delete(name);
                }
            }
        };
        Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
        const sentUnder: string[] = [];
        world.state.fault = ({ op }) => {
            if (op === "create") sentUnder.push([...held].join());
            return undefined;
        };
        const { offline } = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        offline.setScope("alice");
        await new Promise((resolve) => setTimeout(resolve, 5));
        offline.setScope("bob");
        otherTabDone();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sentUnder).toEqual(["rebase-offline-sync:bob"]);
        offline.dispose();
    });
});
