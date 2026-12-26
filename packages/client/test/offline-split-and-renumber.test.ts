/**
 * What happens to the rest of the queue when one write in it is refused, or
 * is given another id than the one it was made with.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { offlineWorld, refused, type OfflineWorld, type Request, type WorldOptions } from "./support/offline-world";
import type { OfflineConfig, OfflineManager } from "../src/offline";
import { MemoryOfflineStore, type OfflineCacheEntry, type PendingMutation } from "../src/offline-store";

const open: OfflineManager[] = [];
afterEach(() => { for (const offline of open.splice(0)) offline.dispose(); });

function setup(options: WorldOptions = {}, config: OfflineConfig = {}) {
    const world = offlineWorld(options);
    const errors: { message: string; data: unknown }[] = [];
    const tab = world.tab({
        syncIntervalMs: 0,
        onSyncError: (error, mutation) => { errors.push({ message: error.message, data: mutation.data }); },
        ...config
    });
    open.push(tab.offline);
    return { world, errors, ...tab, posts: tab.table("posts"), authors: tab.table("authors") };
}

async function offline<T>(world: OfflineWorld, run: () => Promise<T>): Promise<T> {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    world.state.online = false;
    try {
        return await run();
    } finally {
        world.state.online = true;
        Reflect.deleteProperty(navigator, "onLine");
    }
}

/** The server knows no column `bad`. */
const refusesBad = (request: Request) => JSON.stringify(request.data ?? null).includes("\"bad\"") ? refused() : undefined;

describe("several edits merged into one request, one of which is refused", () => {
    it("only that one is undone", async () => {
        const { world, errors, posts, offline: manager } = setup();
        world.rows("posts").set("1", { id: "1", a: 0, b: 0, c: 0 });
        await posts.find();
        await offline(world, async () => {
            await posts.update("1", { a: 1 });
            await posts.update("1", { bad: 1, b: 1 });
            await posts.update("1", { c: 1 });
        });
        world.state.fault = refusesBad;
        await manager.api.sync();
        expect(world.rows("posts").get("1")).toEqual({ id: "1", a: 1, b: 0, c: 1 });
        expect(await posts.findById("1")).toEqual({ id: "1", a: 1, b: 0, c: 1 });
        expect(errors).toEqual([{ message: "Unknown field", data: { bad: 1, b: 1 } }]);
    });

    it("the others are sent in the order they were made, past the tenth", async () => {
        const { world, posts, offline: manager } = setup();
        world.rows("posts").set("1", { id: "1", n: -1 });
        await posts.find();
        await offline(world, async () => {
            for (let n = 0; n < 12; n++) await posts.update("1", n === 0 ? { n, bad: 1 } : { n });
        });
        world.state.fault = refusesBad;
        await manager.api.sync();
        const sent = world.requests.filter((r) => r.op === "update").slice(2).map((r) => (r.data as { n: number }).n);
        expect(sent).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
        expect(world.rows("posts").get("1")).toMatchObject({ n: 11 });
    });

    it("the ones 0.43 had already split are sent in that order too", async () => {
        const store = new MemoryOfflineStore();
        const { world, posts, offline: manager } = setup({}, { store });
        world.rows("posts").set("1", { id: "1", n: -1 });
        for (let n = 0; n < 12; n++) {
            const mutationId = `00mxz1s0xj-0003-2wcrpvxq:${n}`;
            const piece: PendingMutation = { mutationId, collection: "posts", type: "update", id: "1", data: { n }, queuedAt: 1, schemaVersion: 2 };
            await store.enqueue(`anon|${mutationId}`, piece);
        }
        await offline(world, () => posts.update("1", { last: true }));
        await manager.api.sync();
        expect(world.rows("posts").get("1")).toEqual({ id: "1", n: 11, last: true });
    });
});

describe("rows created together offline, which the server numbers itself", () => {
    const options: WorldOptions = { serialIds: true, references: { posts: { author_id: "authors" } } };

    it("are followed by the writes that name them", async () => {
        const { world, errors, posts, authors, offline: manager } = setup(options);
        world.rows("authors").set("900", { id: 900, name: "first" });
        world.rows("posts").set("901", { id: 901, title: "first" });
        await posts.find();
        await authors.find();
        await offline(world, async () => {
            const [ada, bob] = await authors.createMany([{ name: "Ada" }, { name: "Bob" }]);
            await posts.create({ title: "by Ada", author_id: ada.id });
            await posts.createMany([{ title: "by Bob", author_id: bob.id }]);
            await posts.update(901, { author_id: bob.id });
        });
        await manager.api.sync();
        const id = (name: string) => [...world.rows("authors").values()].find((row) => row.name === name)?.id;
        const by = Object.fromEntries([...world.rows("posts").values()].map((row) => [row.title, row.author_id]));
        expect(by).toEqual({ "by Ada": id("Ada"), "by Bob": id("Bob"), first: id("Bob") });
        expect(errors).toEqual([]);
    });

    it("are followed when they were queued by 0.43, which did not say which ids it made", async () => {
        const store = new MemoryOfflineStore();
        const { world, errors, manager, posts } = (({ offline: manager, ...rest }) => ({ ...rest, manager }))(setup(options, { store }));
        const queued = (n: number, rest: Pick<PendingMutation, "collection" | "type" | "id" | "generatedId" | "data">) =>
            store.enqueue(`anon|00mxz1s0xj-000${n}-2wcrpvxq`, { ...rest, mutationId: `00mxz1s0xj-000${n}-2wcrpvxq`, queuedAt: 1_797_965_554_697, schemaVersion: 2 });
        await queued(1, { collection: "authors", type: "createMany", data: [{ id: -1797965554696964, name: "Ada" }] });
        await queued(2, { collection: "posts", type: "create", generatedId: true, id: -1797965554696965, data: { id: -1797965554696965, author_id: -1797965554696964 } });
        await posts.find();
        await manager.api.sync();
        const [ada] = world.rows("authors").values();
        expect([...world.rows("posts").values()].map((row) => row.author_id)).toEqual([ada.id]);
        expect(errors).toEqual([]);
    });

    it("take the writes that name them along when they are refused", async () => {
        const { world, errors, posts, authors, offline: manager } = setup(options);
        await posts.find();
        await offline(world, async () => {
            const [ada] = await authors.createMany([{ name: "Ada", bad: 1 }]);
            await posts.create({ title: "by Ada", author_id: ada.id });
            await posts.create({ title: "by nobody" });
        });
        world.state.fault = refusesBad;
        await manager.api.sync();
        expect(errors).toHaveLength(2);
        expect(errors[1].message).toMatch(/^Not sent/);
        expect([...world.rows("posts").values()].map((row) => row.title)).toEqual(["by nobody"]);
    });

    it("are followed by each of several merged edits, when those are sent one by one", async () => {
        const { world, posts, authors, offline: manager } = setup(options);
        world.rows("authors").set("900", { id: 900, name: "first" });
        world.rows("posts").set("901", { id: 901, title: "first" });
        await posts.find();
        await authors.find();
        await offline(world, async () => {
            const ada = await authors.create({ name: "Ada" });
            await posts.update(901, { author_id: ada.id });
            await posts.update(901, { bad: 1 });
        });
        world.state.fault = refusesBad;
        await manager.api.sync();
        const ada = [...world.rows("authors").values()].find((row) => row.name === "Ada");
        expect(ada?.id).toBe(1);
        expect(world.rows("posts").get("901")).toEqual({ id: 901, title: "first", author_id: ada?.id });
    });

    it("are sent as the same batch again when the tab closed while taking the server's ids", async () => {
        class ClosesAfterOne extends MemoryOfflineStore {
            closed = false;
            closes = true;
            override async setCache(key: string, entry: OfflineCacheEntry) {
                if (this.closed) return new Promise<never>(() => {});
                await super.setCache(key, entry);
                if (this.closes && key.includes("|alias|")) this.closed = true;
            }
        }
        const store = new ClosesAfterOne();
        const first = setup(options, { store });
        first.world.rows("authors").set("900", { id: 900, name: "first" });
        await first.authors.find();
        await offline(first.world, () => first.authors.createMany([{ name: "Ada" }, { name: "Bob" }]));
        void first.offline.api.sync();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(store.closed).toBe(true);
        first.offline.dispose();
        store.closed = store.closes = false;

        const errors: Error[] = [];
        const next = first.world.tab({ store, syncIntervalMs: 0, onSyncError: (error) => { errors.push(error); } });
        open.push(next.offline);
        await next.table("authors").find();
        await next.offline.api.sync();
        expect(errors).toEqual([]);
        expect([...first.world.rows("authors").values()].map((row) => row.name)).toEqual(["first", "Ada", "Bob"]);
        expect((await next.table("authors").find()).data).toHaveLength(3);
        expect(next.offline.api.status().pending).toBe(0);
    });
});
