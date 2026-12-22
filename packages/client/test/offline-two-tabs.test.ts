/**
 * A write made in one tab while another tab is sending the queue they share.
 *
 * Whether it may join the queued write before it, or cancel it, depends on
 * whether that one has been sent, which only the other tab knew. The edit
 * joined a request that had already gone out, and was dropped from the queue
 * with it; the delete took the create back out of the queue while the server
 * was inserting the row.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "@jest/globals";
import { connectTabs, offlineWorld, type OfflineWorld } from "./support/offline-world";
import type { Row } from "./support/offline-fake-server";
import type { OfflineManager } from "../src/offline";
import { IndexedDBOfflineStore, type PendingMutation, type QueueChange } from "../src/offline-store";
import type { TableClient } from "../src/table";

/** A tab's connection to the database both share, which reports each thing the tab does with the queue. */
class TabStore extends IndexedDBOfflineStore {
    constructor(private readonly step: () => Promise<void>) {
        super();
    }
    private async around<T>(run: () => Promise<T>): Promise<T> {
        await this.step();
        const result = await run();
        await this.step();
        return result;
    }
    override getCache(key: string) { return this.around(() => super.getCache(key)); }
    override enqueue(key: string, mutation: PendingMutation) { return this.around(() => super.enqueue(key, mutation)); }
    override dequeue(key: string) { return this.around(() => super.dequeue(key)); }
    override listQueue(prefix: string) { return this.around(() => super.listQueue(prefix)); }
    override changeQueue<T>(prefix: string, keys: readonly string[] | undefined, decide: (entries: PendingMutation[]) => QueueChange<T>) {
        return this.around(() => super.changeQueue(prefix, keys, decide));
    }
}

const open: OfflineManager[] = [];
afterEach(() => { for (const offline of open.splice(0)) offline.dispose(); });

type Posts = TableClient<Row>;

interface Scenario {
    name: string;
    /** Queued by tab A while offline. */
    queued: (posts: Posts) => Promise<string | number>;
    /** Made in tab A while tab B sends that. */
    then: (posts: Posts, id: string | number) => Promise<unknown>;
    /** The row the server ends up with. */
    ends: Row | undefined;
    serialIds?: boolean;
}

const created = async (posts: Posts) => (await posts.create({ title: "one", body: "b" })).id as string | number;
const edited = async (posts: Posts) => {
    await posts.update("known", { title: "one" });
    return "known";
};
const scenarios: Scenario[] = [
    { name: "an edit of a row being created", queued: created, then: (p, id) => p.update(id, { title: "two" }), ends: { title: "two", body: "b" } },
    { name: "a delete of a row being created", queued: created, then: (p, id) => p.delete(id), ends: undefined },
    { name: "a bulk edit of a row being created", queued: created, then: (p, id) => p.updateMany([{ id, data: { title: "two" } }]), ends: { title: "two", body: "b" } },
    { name: "a bulk delete of a row being created", queued: created, then: (p, id) => p.deleteMany([id]), ends: undefined },
    { name: "an edit of a row being edited", queued: edited, then: (p, id) => p.update(id, { title: "two" }), ends: { title: "two", body: "old" } },
    { name: "a delete of a row being edited", queued: edited, then: (p, id) => p.delete(id), ends: undefined },
    { name: "an edit of a row the server is numbering", queued: created, then: (p, id) => p.update(id, { title: "two" }), ends: { title: "two", body: "b" }, serialIds: true },
    { name: "a delete of a row the server is numbering", queued: created, then: (p, id) => p.delete(id), ends: undefined, serialIds: true }
];

/**
 * Run a scenario with tab A's second write made at the `at`th step of tab B's
 * replay: before or after each thing B does with the store, or while the
 * request is on the wire. Says whether the replay got that far.
 */
async function interleave(world: OfflineWorld, scenario: Scenario, at: number): Promise<boolean> {
    globalThis.indexedDB = new IDBFactory();
    const disk = new IndexedDBOfflineStore();
    let steps = -1;
    let second: Promise<unknown> | undefined;
    let write: (() => Promise<unknown>) | undefined;
    const step = async () => {
        if (steps < 0 || steps++ !== at || !write) return;
        second = write();
        await second;
    };
    const a = world.tab({ store: disk, crossTab: true });
    const b = world.tab({ store: new TabStore(step), crossTab: true, syncIntervalMs: 0 });
    open.push(a.offline, b.offline);
    const posts = a.table("posts");
    await posts.find();
    // Tab A has found the connection gone, and goes on writing as if it had
    // not come back yet: nothing it writes here is attempted before it queues.
    world.state.online = false;
    await posts.find();
    const id = await scenario.queued(posts);
    world.state.online = true;
    let replaying = true;
    world.state.gate = () => replaying ? step() : undefined;
    write = () => scenario.then(posts, id);

    steps = 0;
    await b.offline.api.sync();
    replaying = false;
    const reached = second !== undefined;
    if (!reached) await write();
    await a.offline.api.sync();
    await b.offline.api.sync();
    expect(await disk.listQueue("")).toEqual([]);
    expect([at, a.offline.api.status().pending, b.offline.api.status().pending]).toEqual([at, 0, 0]);
    return reached;
}

describe("a write made in one tab while another replays the row's queued write", () => {
    for (const scenario of scenarios) {
        it(`${scenario.name} reaches the server, whenever it is made`, async () => {
            let at = 0;
            for (let reached = true; reached; at++) {
                const world = offlineWorld({ serialIds: scenario.serialIds });
                if (scenario.serialIds) world.rows("posts").set("900", { id: 900, title: "old", body: "old" });
                else world.rows("posts").set("known", { id: "known", title: "old", body: "old" });
                const before = [...world.rows("posts").keys()];
                reached = await interleave(world, scenario, at);
                const rows = [...world.rows("posts").values()]
                    .filter((row) => scenario.queued === edited || !before.includes(String(row.id)))
                    .map(({ id: _, ...row }) => row);
                expect({ at, rows }).toEqual({ at, rows: scenario.ends ? [scenario.ends] : [] });
            }
            // It really was made at different points of the replay.
            expect(at).toBeGreaterThan(5);
        });
    }
});

describe("the number of writes a tab shows as pending", () => {
    /** Two tabs, the first with a write queued that both know of. */
    async function twoTabs() {
        globalThis.indexedDB = new IDBFactory();
        const world = offlineWorld();
        world.rows("posts").set("1", { id: "1", title: "old" });
        world.rows("posts").set("2", { id: "2", title: "old" });
        const [a, b] = [0, 1].map(() => world.tab({ store: new IndexedDBOfflineStore(), crossTab: true, syncIntervalMs: 0 }));
        open.push(a.offline, b.offline);
        world.state.online = false;
        await a.table("posts").create({ title: "new" }).catch(() => undefined);
        await b.offline.api.pending();
        world.state.online = true;
        return { world, a, b };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

    it("goes down when the other tab sends them while a write of its own joins the queue", async () => {
        const disconnect = connectTabs();
        try {
            const { world, a, b } = await twoTabs();
            const known = a.table("posts");
            let joined: Promise<unknown> | undefined;
            // The last thing of B's drain: a write it does not get to.
            world.state.fault = (request) => {
                if (request.op !== "create") return undefined;
                world.state.online = false;
                joined ??= known.update("1", { title: "later" });
                return undefined;
            };
            world.state.answerGate = async () => { await joined; };
            await b.offline.api.sync();
            await settle();
            expect(await b.offline.api.pending()).toHaveLength(1);
            expect(a.offline.api.status().pending).toBe(1);
        } finally {
            disconnect();
        }
    });
});
