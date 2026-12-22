/**
 * A write made while online never goes out ahead of an earlier one that has
 * not: one still queued, or one whose request is still on the wire.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { offlineWorld, type OfflineWorld, type Request, type WorldOptions } from "./support/offline-world";
import { networkError, type Row } from "./support/offline-fake-server";
import type { OfflineConfig, OfflineManager } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import type { TableClient } from "../src/table";

const open: OfflineManager[] = [];
afterEach(() => { for (const offline of open.splice(0)) offline.dispose(); });

/** Nothing replays until the test says so, and every write is attempted. */
const BY_HAND: OfflineConfig = { syncIntervalMs: 0 };

function setup(config: OfflineConfig = BY_HAND, options: WorldOptions = {}) {
    const world = offlineWorld(options);
    const tab = world.tab(config);
    open.push(tab.offline);
    world.rows("posts").set("1", { id: "1", title: "old" });
    return { world, ...tab, posts: tab.table("posts"), authors: tab.table("authors") };
}

/** Run writes with the connection gone, without the server ever having seen them. */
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

type Door = [name: string, write: (posts: TableClient<Row>, data: Row) => Promise<unknown>];

const onTheRow: Door[] = [
    ["upsert", (posts, data) => posts.upsert({ id: "1", ...data })],
    ["createMany with upsert", (posts, data) => posts.createMany([{ id: "1", ...data }], { upsert: true })],
    ["update", (posts, data) => posts.update("1", data)],
    ["updateMany", (posts, data) => posts.updateMany([{ id: "1", data }])]
];

describe("a write to a row with an earlier write still queued", () => {
    for (const [name, write] of onTheRow) {
        it(`${name} is sent after it`, async () => {
            const { world, posts, offline: manager } = setup();
            await posts.find();
            await offline(world, () => posts.update("1", { title: "older" }));
            await write(posts, { title: "newer" });
            expect(await posts.findById("1")).toMatchObject({ title: "newer" });
            await manager.api.sync();
            expect(world.rows("posts").get("1")).toMatchObject({ title: "newer" });
            expect(manager.api.status().pending).toBe(0);
        });
    }

    for (const [name, write] of [
        ["create", (posts, data) => posts.create({ id: "1", ...data })],
        ["createMany", (posts, data) => posts.createMany([{ id: "1", ...data }])]
    ] satisfies Door[]) {
        it(`${name} with the id of a row being deleted is sent after the delete`, async () => {
            const { world, posts, offline: manager } = setup();
            await posts.find();
            await offline(world, () => posts.delete("1"));
            await write(posts, { title: "again" });
            await manager.api.sync();
            expect(world.rows("posts").get("1")).toEqual({ id: "1", title: "again" });
        });
    }

    it("is noticed when another tab queued it under the id the row had before the server numbered it", async () => {
        const store = new MemoryOfflineStore();
        const { world, table, offline: first } = setup({ ...BY_HAND, store, crossTab: true }, { serialIds: true });
        const other = world.tab({ ...BY_HAND, store, crossTab: true });
        open.push(other.offline);
        const { id } = await offline(world, () => table("notes").create({ title: "typed" }));
        await first.api.sync();
        const [saved] = [...world.rows("notes").values()];
        // A form opened before that still has the row's first id.
        await offline(world, () => table("notes").update(String(id), { title: "older" }));

        await other.table("notes").update(saved.id as number, { title: "newer" });
        await other.offline.api.sync();
        await first.api.sync();
        expect(world.rows("notes").get(String(saved.id))).toMatchObject({ title: "newer" });
        expect(await first.api.pending()).toEqual([]);
    });

    it("is noticed when another tab queued it", async () => {
        const store = new MemoryOfflineStore();
        const { world, posts, offline: manager } = setup({ ...BY_HAND, store, crossTab: true });
        const other = world.tab({ ...BY_HAND, store, crossTab: true });
        open.push(other.offline);
        await posts.find();
        const theirs = other.table("posts");
        await theirs.find();
        await offline(world, () => theirs.update("1", { title: "older" }));
        await posts.update("1", { title: "newer" });
        await manager.api.sync();
        expect(world.rows("posts").get("1")).toMatchObject({ title: "newer" });
    });
});

describe("a write that names a row still waiting to be created", () => {
    const naming: Door[] = [
        ["create", (posts, data) => posts.create({ id: "2", ...data })],
        ["createMany", (posts, data) => posts.createMany([{ id: "2", ...data }])],
        ["upsert", (posts, data) => posts.upsert({ id: "2", ...data })],
        ["update", (posts, data) => posts.update("1", data)],
        ["updateMany", (posts, data) => posts.updateMany([{ id: "1", data }])]
    ];
    for (const [name, write] of naming) {
        it(`${name} is sent after the create, with the id the server gave it`, async () => {
            const { world, posts, authors, offline: manager } = setup(BY_HAND, {
                serialIds: true,
                references: { posts: { author_id: "authors" } }
            });
            world.rows("authors").set("900", { id: 900, name: "first" });
            await posts.find();
            await authors.find();
            const author = await offline(world, () => authors.create({ name: "Ada" }));
            await write(posts, { author_id: author.id });
            await manager.api.sync();
            const ada = [...world.rows("authors").values()].find((row) => row.name === "Ada");
            const named = [...world.rows("posts").values()].filter((row) => row.author_id !== undefined);
            expect(named.map((row) => row.author_id)).toEqual([ada?.id]);
            expect(manager.api.status()).toEqual(expect.objectContaining({ pending: 0 }));
            expect(manager.api.status().lastError).toBeUndefined();
        });
    }

    it("is refused when it is a filtered write, which cannot be queued", async () => {
        const { world, posts, authors } = setup();
        const author = await offline(world, () => authors.create({ name: "Ada" }));
        await expect(posts.updateWhere({ where: { title: ["==", "old"] } }, { author_id: author.id }))
            .rejects.toMatchObject({ code: "OFFLINE_FILTERED_WRITE_UNSUPPORTED" });
    });
});

describe("an upsert only the server can place, with writes to the table still queued", () => {
    it("is sent once they have been", async () => {
        const { world, posts, offline: manager } = setup();
        await posts.find();
        await offline(world, () => posts.create({ slug: "a", title: "older" }));
        await posts.upsert({ slug: "a", title: "newer" }, { onConflict: ["slug"] });
        expect([...world.rows("posts").values()].filter((row) => row.slug === "a")).toMatchObject([{ title: "newer" }]);
        expect(manager.api.status().pending).toBe(0);
    });

    it("is refused when they cannot be sent", async () => {
        const { world, posts } = setup();
        await posts.find();
        await offline(world, () => posts.create({ slug: "a", title: "older" }));
        world.state.fault = (request) => request.op === "create" ? networkError() : undefined;
        await expect(posts.upsert({ slug: "a", title: "newer" }, { onConflict: ["slug"] }))
            .rejects.toMatchObject({ code: "OFFLINE_UPSERT_UNSUPPORTED" });
        await expect(posts.createMany([{ slug: "a", title: "newer" }], { upsert: true, onConflict: ["slug"] }))
            .rejects.toMatchObject({ code: "OFFLINE_UPSERT_UNSUPPORTED" });
        expect(world.writes().filter((write) => write.startsWith("upsert") || write.startsWith("createMany"))).toEqual([]);
    });
});

describe("an upsert only the server can place, whose answer was lost", () => {
    it("is queued, since it may have been applied, and applied once", async () => {
        const { world, posts, offline: manager } = setup();
        await posts.find();
        world.state.fault = (request) => request.op === "upsert" ? "lost" : undefined;
        await posts.upsert({ slug: "a", title: "new" }, { onConflict: ["slug"] });
        expect(manager.api.status().pending).toBe(1);
        world.state.fault = undefined;
        await manager.api.sync();
        expect(world.applied).toHaveLength(1);
        expect([...world.rows("posts").values()].filter((row) => row.slug === "a")).toMatchObject([{ title: "new" }]);
        expect((await posts.find()).data).toHaveLength(2);
        expect(manager.api.status()).toMatchObject({ pending: 0 });
    });

    it("says that its outcome is unknown when a conflict rule keeps it from being queued", async () => {
        const { world, posts } = setup();
        await posts.find();
        world.state.fault = (request) => request.op === "upsert" ? "lost" : undefined;
        await expect(posts.upsert({ id: "1", title: "new" }, { ignoreDuplicates: true, idempotencyKey: "mine" }))
            .rejects.toMatchObject({ code: "NETWORK_ERROR", details: { idempotencyKey: "mine" } });
    });
});

describe("a row the server has made and this device does not know it by yet", () => {
    it("is not written to ahead of what is queued for it", async () => {
        const { world, posts, offline: manager } = setup(BY_HAND, { serialIds: true });
        world.rows("posts").clear();
        world.rows("posts").set("900", { id: 900, title: "other" });
        await posts.find();
        await offline(world, async () => {
            const { id } = await posts.create({ title: "older" });
            await posts.updateMany([{ id: id as number, data: { title: "old" } }]);
        });
        // Created, and shown by a read before the answer to the create arrives.
        let edited: Promise<unknown> | undefined;
        world.state.answerGate = async (request) => {
            if (request.op !== "create") return;
            world.state.answerGate = undefined;
            const seen = (await posts.find()).data.find((row) => row.id === 1);
            expect(seen).toMatchObject({ title: "older" });
            edited = posts.update(1, { title: "newer" });
            await edited;
        };
        await manager.api.sync();
        await manager.api.sync();
        expect(edited).toBeDefined();
        expect(world.rows("posts").get("1")).toMatchObject({ title: "newer" });
        expect(manager.api.status().pending).toBe(0);
    });

    it("is not either when the table was empty here, and the row went by a UUID", async () => {
        const { world, posts, offline: manager } = setup(BY_HAND, { serialIds: true });
        world.rows("posts").clear();
        await posts.find();
        await offline(world, async () => {
            const { id } = await posts.create({ title: "older" });
            expect(typeof id).toBe("string");
            await posts.updateMany([{ id: String(id), data: { title: "old" } }]);
        });
        let edited: Promise<unknown> | undefined;
        world.state.answerGate = async (request) => {
            if (request.op !== "create") return;
            world.state.answerGate = undefined;
            expect((await posts.find()).data.find((row) => row.id === 1)).toMatchObject({ title: "older" });
            edited = posts.update(1, { title: "newer" });
            await edited;
        };
        await manager.api.sync();
        await manager.api.sync();
        expect(edited).toBeDefined();
        expect(world.rows("posts").get("1")).toMatchObject({ title: "newer" });
        expect(manager.api.status().pending).toBe(0);
    });

    it("nor is any that a queued upsert may turn out to be for", async () => {
        const { world, posts, offline: manager } = setup();
        world.rows("posts").set("1", { id: "1", slug: "a", title: "old" });
        await posts.find();
        world.state.fault = (request) => request.op === "upsert" ? networkError() : undefined;
        await posts.upsert({ slug: "a", title: "older" }, { onConflict: ["slug"] });
        world.state.fault = undefined;
        await posts.update("1", { title: "newer" });
        await manager.api.sync();
        expect(world.rows("posts").get("1")).toMatchObject({ title: "newer" });
    });
});

describe("a write made while an earlier one to the row is on the wire", () => {
    const doors: Door[] = [...onTheRow, ["deleteMany", (posts) => posts.deleteMany(["1"])], ["delete", (posts) => posts.delete("1")]];
    for (const [name, write] of doors) {
        it(`${name} waits to see whether that one has to be queued`, async () => {
            const { world, posts, offline: manager } = setup();
            await posts.find();
            // The first request never arrives, which shows only later.
            let first: Request | undefined;
            let fail!: () => void;
            const failing = new Promise<void>((resolve) => { fail = resolve; });
            world.state.gate = (request) => {
                if (request.op === "find" || first) return undefined;
                first = request;
                return failing.then(() => { throw networkError(); });
            };
            const older = posts.update("1", { title: "older" });
            const newer = write(posts, { title: "newer" });
            await new Promise((resolve) => setTimeout(resolve, 5));
            fail();
            await Promise.all([older, newer]);
            await manager.api.sync();
            expect(world.rows("posts").get("1")?.title).toBe(name.startsWith("delete") ? undefined : "newer");
            expect(manager.api.status().pending).toBe(0);
        });
    }
});

describe("an onConflict callback that writes", () => {
    it("does not wait for an upsert that is waiting for the replay the callback belongs to", async () => {
        const { world, posts, offline: manager } = setup({
            ...BY_HAND,
            onConflict: async () => {
                upserting ??= posts.upsert({ slug: "a", title: "newer" }, { onConflict: ["slug"] }).catch(() => undefined);
                await new Promise((resolve) => setTimeout(resolve, 5));
                await posts.create({ id: "log", title: "conflict" });
                return "overwrite" as const;
            }
        });
        let upserting: Promise<unknown> | undefined;
        await posts.find();
        await offline(world, () => posts.update("1", { title: "mine" }, { ifMatch: "\"v1\"" }));
        let refusals = 0;
        world.state.fault = (request) => request.op === "update" && refusals++ === 0
            ? Object.assign(networkError(), { status: 412, code: "PRECONDITION_FAILED" })
            : undefined;
        await manager.api.sync();
        await upserting?.catch(() => undefined);
        expect(world.rows("posts").get("log")).toMatchObject({ title: "conflict" });
        expect(world.rows("posts").get("1")).toMatchObject({ title: "mine" });
    }, 10_000);
});
