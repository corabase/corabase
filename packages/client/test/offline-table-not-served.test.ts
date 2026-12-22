import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore } from "../src/offline-store";
import type { TableClient } from "../src/table";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

const DAY = 24 * 60 * 60_000;
const notServed = (code = "TABLE_NOT_FOUND") => new CorabaseApiError("Unknown table 'posts'.", { status: 404, code });

/** A rolling deploy or a rollback takes a table away for a while; a schema change, for good. */
describe("a queued write to a table the server does not serve", () => {
    beforeEach(() => { jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "setTimeout"] }); });
    afterEach(() => {
        jest.useRealTimers();
        restoreNavigator();
    });

    async function queued(write: (table: (name: string) => TableClient<Row>) => Promise<unknown>) {
        const world = offlineWorld();
        for (const id of ["p1", "p2"]) world.rows("posts").set(id, { id, title: "old" });
        const told: [string | undefined, unknown][] = [];
        const { offline, table } = world.tab({
            syncIntervalMs: 0,
            onSyncError: (error, { data, id }) => told.push([error instanceof CorabaseApiError ? error.code : error.message, data ?? id])
        });
        await table("posts").find();
        setNavigatorOnLine(false);
        await write(table);
        setNavigatorOnLine(true);
        /** Whether the server serves posts. */
        const serve = (served: boolean, code?: string) => {
            world.state.fault = ({ table: name }) => name === "posts" && !served ? notServed(code) : undefined;
        };
        return { world, told, offline, table, serve };
    }

    it.each(["TABLE_NOT_FOUND", "NO_TABLES"])("is kept with the reason, and goes when the table is back (%s)", async (code) => {
        const { world, told, offline, serve } = await queued(async (table) => {
            await table("posts").create({ title: "typed" }, "p3");
            await table("posts").update("p1", { title: "edited" });
            await table("posts").delete("p2");
            await table("notes").create({ text: "fine" });
        });
        serve(false, code);
        for (let day = 0; day < 6; day++) {
            for (let i = 0; i < 4; i++) await offline.sync();
            jest.setSystemTime(Date.now() + DAY);
        }
        expect(told).toEqual([]);
        expect(world.rows("notes").size).toBe(1);
        expect((await offline.api.pending()).map(({ type }) => type)).toEqual(["create", "update", "delete"]);
        expect((await offline.api.pending())[0].lastError).toContain("Unknown table");

        serve(true);
        expect(await offline.sync()).toEqual({ flushed: 3, remaining: 0 });
        expect([...world.rows("posts").values()].map((row) => row.title).sort()).toEqual(["edited", "typed"]);
        offline.dispose();
    });

    it("is reported, and undone, when the table has been gone for a week", async () => {
        const { told, offline, table, serve } = await queued(async (on) => {
            await on("posts").create({ title: "typed" }, "p3");
            await on("posts").update("p1", { title: "edited" });
            await on("posts").delete("p2");
        });
        serve(false);
        await offline.sync();
        jest.setSystemTime(Date.now() + 7 * DAY);
        await offline.sync();
        expect(told).toEqual([
            ["TABLE_NOT_FOUND", expect.objectContaining({ title: "typed" })],
            ["TABLE_NOT_FOUND", { title: "edited" }],
            ["TABLE_NOT_FOUND", "p2"]
        ]);
        expect(await offline.api.pending()).toEqual([]);
        // The rows are as they were: nobody said they are gone.
        setNavigatorOnLine(false);
        expect((await table("posts").find()).data).toEqual([{ id: "p1", title: "old" }, { id: "p2", title: "old" }]);
        offline.dispose();
    });

    it("has a week from when it was first told so, however long ago it was made", async () => {
        const { told, offline, serve } = await queued((table) => table("posts").create({ title: "typed" }));
        jest.setSystemTime(Date.now() + 30 * DAY);
        serve(false);
        await offline.sync();
        jest.setSystemTime(Date.now() + 6 * DAY);
        await offline.sync();
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("has a new week when the table was back in between", async () => {
        const { world, told, offline, serve } = await queued(async (table) => {
            await table("posts").create({ title: "first" });
            await table("posts").create({ title: "second" });
        });
        serve(false);
        await offline.sync();
        jest.setSystemTime(Date.now() + 6 * DAY);
        // The table is back for the first, and the network goes before the second.
        world.state.fault = ({ op, data }) => op === "create" && JSON.stringify(data).includes("second") ? "lost" : undefined;
        await offline.sync();
        serve(false);
        jest.setSystemTime(Date.now() + 2 * DAY);
        await offline.sync();
        expect(told).toEqual([]);
        expect(await offline.api.pending()).toHaveLength(1);
        offline.dispose();
    });
});

describe("findById() on a table the server does not serve", () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const row = { id: "p1", title: "old" };

    it.each([
        ["throws, and keeps the row that was read before", "TABLE_NOT_FOUND", 1],
        ["is undefined for a row that is gone, which goes from the local database too", "NOT_FOUND", 0]
    ])("%s", async (_what, code, kept) => {
        let answer = () => json({ data: [row], meta: { total: 1, limit: 20, offset: 0, hasMore: false } });
        const client = createCorabaseClient({
            baseUrl: "http://api.test",
            anonymous: true,
            fetch: async () => answer(),
            auth: { persistSession: false },
            offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0 }
        });
        await client.auth.isInitialized();
        const posts = client.data.table("posts");
        await posts.find();
        answer = () => json({ error: { message: "Not there", code } }, 404);
        const read = posts.findById("p1");
        if (kept) await expect(read).rejects.toMatchObject({ code });
        else expect(await read).toBeUndefined();
        answer = () => { throw new TypeError("Failed to fetch"); };
        expect((await posts.find()).data).toHaveLength(kept);
        client.close();
    });
});
