/**
 * Every write is sent once, and never over a newer one.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { offlineWorld, type OfflineWorld, type WorldOptions } from "./support/offline-world";
import type { Row } from "./support/offline-fake-server";
import type { OfflineConfig, OfflineManager } from "../src/offline";
import {
    MemoryOfflineStore,
    compareMutationIds,
    createMutationId,
    createMutationIdAfter,
    pieceMutationId,
    type OfflineStore,
    type PendingMutation
} from "../src/offline-store";

const open: OfflineManager[] = [];
afterEach(() => {
    for (const offline of open.splice(0)) offline.dispose();
    jest.restoreAllMocks();
});

const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
};
const turn = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup(config: OfflineConfig = {}, options: WorldOptions = {}) {
    const world = offlineWorld(options);
    const tab = world.tab(config);
    open.push(tab.offline);
    return { world, ...tab, posts: tab.table("posts") };
}

/** The tab finds the connection gone: until it is back, nothing is attempted before it queues. */
async function goOffline(world: OfflineWorld, table: { find(): Promise<unknown> }): Promise<void> {
    world.state.online = false;
    await table.find().catch(() => undefined);
}

const seed = (world: OfflineWorld, ...rows: Row[]) => {
    for (const row of rows) world.rows("posts").set(String(row.id), row);
};

describe("edits of one row made at once, offline", () => {
    it("are all in the local row", async () => {
        const { world, posts } = setup();
        seed(world, { id: "1", a: 0, b: 0, c: 0 });
        await posts.find();
        await goOffline(world, posts);

        const answers = await Promise.all([
            posts.update("1", { a: 1 }),
            posts.updateMany([{ id: "1", data: { b: 1 } }]),
            posts.update("1", { c: 1 })
        ]);

        expect(await posts.findById("1")).toEqual({ id: "1", a: 1, b: 1, c: 1 });
        expect(answers[2]).toEqual({ id: "1", a: 1, b: 1, c: 1 });
    });

    it("leave the first one in place when the second is refused", async () => {
        const { world, offline, posts } = setup();
        seed(world, { id: "1", a: 0, b: 0 });
        await posts.find();
        await goOffline(world, posts);
        await Promise.all([posts.update("1", { a: 1 }), posts.updateMany([{ id: "1", data: { b: 1 } }])]);
        const [, second] = await offline.api.pending();
        expect(second.rollback?.rows).toEqual({ "1": { id: "1", a: 1, b: 0 } });
    });
});

describe("a replay that reads the queue again while an edit joins it", () => {
    it("sends the edit", async () => {
        const read = deferred();
        let hold = false;
        class SlowRead extends MemoryOfflineStore {
            override async listQueue(prefix: string) {
                const queue = await super.listQueue(prefix);
                if (hold) await read.promise;
                return queue;
            }
        }
        const { world, offline, posts } = setup({ store: new SlowRead(), syncIntervalMs: 0 });
        seed(world, { id: "1", title: "old" });
        await posts.find();
        Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
        await posts.update("1", { title: "first" });
        hold = true;
        const drain = offline.api.sync();
        await turn();
        const second = posts.update("1", { title: "second" });
        await turn();
        Reflect.deleteProperty(navigator, "onLine");
        hold = false;
        read.resolve();
        await Promise.all([drain, second]);
        await offline.api.sync();

        expect(world.rows("posts").get("1")).toMatchObject({ title: "second" });
    });
});

describe("the queue's order", () => {
    it("is the order the writes were made in when the device's clock steps back", async () => {
        const { world, offline, posts } = setup();
        seed(world, { id: "1", title: "old" }, { id: "2", title: "old" });
        await posts.find();
        await goOffline(world, posts);
        const now = Date.now();
        jest.spyOn(Date, "now").mockReturnValue(now + 3_600_000);
        await posts.update("1", { title: "first" });
        await posts.update("2", { title: "between" });
        jest.spyOn(Date, "now").mockReturnValue(now);
        await posts.update("1", { title: "second" });
        jest.restoreAllMocks();

        world.state.online = true;
        await offline.api.sync();

        expect(world.rows("posts").get("1")).toMatchObject({ title: "second" });
    });

    it("puts an id after any other, whatever the clock says", () => {
        const later = createMutationId(Date.now() + 1_000_000);
        const ids = [later, pieceMutationId(later, 11), `${later}:2`, "0000000000-zzzz-abcdefgh", "zzzzzzzzz1-zzzz-abcdefgh", "a-foreign-id", "zz"];
        for (const last of ids) {
            const next = createMutationIdAfter(last, 1_000);
            expect([last, compareMutationIds(next, last) > 0]).toEqual([last, true]);
            // The store lists by key, so it has to hold there as well.
            expect([last, next > last]).toEqual([last, true]);
        }
        expect(createMutationIdAfter(undefined, 1_000)).toMatch(/^00000000rs-/);
    });

    it("counts the pieces of a split write by number, padded or not", () => {
        const merged = createMutationId(1_000);
        const next = createMutationIdAfter(merged, 1_000);
        const ordered = [merged, `${merged}:0`, `${merged}:2`, `${merged}:10`, `${merged}:10:1`, next];
        expect([...ordered].reverse().sort(compareMutationIds)).toEqual(ordered);
        const pieces = Array.from({ length: 12 }, (_, i) => pieceMutationId(merged, i));
        expect([...pieces].reverse().sort()).toEqual(pieces);
    });
});

/** A store of the app's own, over one database, with no step of the kind the built-in ones have. */
function appStore(disk: MemoryOfflineStore): OfflineStore {
    const slowly = async <T>(run: () => Promise<T>): Promise<T> => {
        await turn();
        const result = await run();
        await turn();
        return result;
    };
    return {
        getCache: (key) => disk.getCache(key),
        setCache: (key, entry) => disk.setCache(key, entry),
        setCacheMany: (entries) => disk.setCacheMany(entries),
        deleteCache: (keys) => disk.deleteCache(keys),
        listCache: (prefix) => disk.listCache(prefix),
        listCacheEntries: (prefix) => disk.listCacheEntries(prefix),
        enqueue: (key, mutation: PendingMutation) => slowly(() => disk.enqueue(key, mutation)),
        dequeue: (key) => slowly(() => disk.dequeue(key)),
        listQueue: (prefix) => slowly(() => disk.listQueue(prefix)),
        clear: (prefix) => disk.clear(prefix)
    };
}

describe("a store of the app's own that tabs share", () => {
    it("keeps two edits made at once in two tabs", async () => {
        const held = new Map<string, Promise<unknown>>();
        Object.defineProperty(navigator, "locks", {
            configurable: true,
            value: {
                request: (name: string, run: () => Promise<unknown>) => {
                    const next = (held.get(name) ?? Promise.resolve()).then(run, run);
                    held.set(name, next.catch(() => undefined));
                    return next;
                }
            }
        });
        try {
            const world = offlineWorld();
            seed(world, { id: "1", a: 0, b: 0 });
            const disk = new MemoryOfflineStore();
            const [one, two] = [0, 1].map(() => world.tab({ store: appStore(disk), crossTab: true }));
            open.push(one.offline, two.offline);
            const [first, second] = [one.table("posts"), two.table("posts")];
            await first.find();
            await second.find();
            await goOffline(world, first);
            await goOffline(world, second);
            await first.update("1", { title: "typed" });
            await Promise.all([first.update("1", { a: 1 }), second.update("1", { b: 1 })]);

            world.state.online = true;
            await one.offline.api.sync();

            expect(world.rows("posts").get("1")).toMatchObject({ title: "typed", a: 1, b: 1 });
        } finally {
            Reflect.deleteProperty(navigator, "locks");
        }
    });
});
