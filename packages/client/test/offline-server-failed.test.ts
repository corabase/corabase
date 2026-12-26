import { afterEach, describe, expect, it } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import type { OfflineConfig } from "../src/offline";
import type { TableClient } from "../src/table";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { busy, offlineWorld, refused, type Fault } from "./support/offline-world";

const crashed = () => new CorabaseApiError("Internal server error", { status: 500, code: "INTERNAL_ERROR" });

/** A plain 500: the server failed over this write, maybe this once. */
describe("a queued write the server fails over", () => {
    afterEach(restoreNavigator);

    async function queued(write: (table: (name: string) => TableClient<Row>) => Promise<unknown>, config: OfflineConfig = {}, options = {}) {
        const world = offlineWorld(options);
        for (const id of ["p1", "p2"]) world.rows("posts").set(id, { id, title: "old" });
        const told: [string, unknown][] = [];
        const { offline, table } = world.tab({
            syncIntervalMs: 0, onSyncError: (error, { data, id }) => told.push([error.message, data ?? id]), ...config
        });
        await table("posts").find();
        setNavigatorOnLine(false);
        await write(table);
        setNavigatorOnLine(true);
        world.requests.length = 0;
        const failFor = (bad: (data: string) => boolean, fault: () => Fault = crashed) => {
            world.state.fault = (request) => !request.op.startsWith("find") && bad(JSON.stringify(request)) ? fault() : undefined;
        };
        const waiting = async () => (await offline.api.pending()).map((op) => op.data ?? op.id);
        return { world, told, offline, failFor, waiting };
    }

    it("is tried again, and is saved when that was the once", async () => {
        const { world, told, offline, failFor } = await queued((table) => table("posts").update("p1", { title: "new" }));
        failFor(() => true);
        for (let i = 0; i < 4; i++) await offline.sync();
        failFor(() => false);
        await offline.sync();
        expect(world.rows("posts").get("p1")).toMatchObject({ title: "new" });
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("is given up on after maxRetries, undone and reported", async () => {
        const { told, offline, failFor, waiting } = await queued((table) => table("posts").update("p1", { title: "new" }), { maxRetries: 3 });
        failFor(() => true);
        await offline.sync();
        await offline.sync();
        expect(told).toEqual([]);
        await offline.sync();
        expect(told).toEqual([["Internal server error", { title: "new" }]]);
        expect(await waiting()).toEqual([]);
        offline.dispose();
    });

    it("does not hold up the ones that have nothing to do with it, and holds the ones that do", async () => {
        const { world, told, offline, failFor, waiting } = await queued(async (table) => {
            await table("authors").create({ name: "boom" }, "ann");
            await table("posts").update("p1", { title: "new" });
            await table("posts").create({ title: "hers", author_id: "ann" }, "p3");
            await table("posts").update("p3", { note: "on hers" });
            await table("posts").delete("p2");
        }, {}, { references: { posts: { author_id: "authors" } } });
        failFor((request) => request.includes("boom"));
        await offline.sync();
        expect(world.rows("posts").get("p1")).toMatchObject({ title: "new" });
        expect(world.rows("posts").has("p2")).toBe(false);
        expect(await waiting()).toEqual([{ id: "ann", name: "boom" }, { id: "p3", title: "hers", author_id: "ann", note: "on hers" }]);

        failFor(() => false);
        await offline.sync();
        expect(world.rows("posts").get("p3")).toMatchObject({ author_id: "ann", note: "on hers" });
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("keeps a delete behind a write that names the row", async () => {
        const { world, offline, failFor, waiting } = await queued(async (table) => {
            await table("notes").create({ text: "boom", post_id: "p1" }, "n1");
            await table("posts").delete("p1");
        });
        failFor((request) => request.includes("boom"));
        await offline.sync();
        expect(world.rows("posts").has("p1")).toBe(true);
        expect(await waiting()).toHaveLength(2);
        offline.dispose();
    });

    it("holds an edit by number of what may be the row it made", async () => {
        const world = offlineWorld({ serialIds: true });
        const { offline, table } = world.tab({ syncIntervalMs: 0 });
        const notes = table("notes");
        world.rows("notes").set("7", { id: 7, text: "old" });
        await notes.find();
        // Saved, and the answer was a 500; a read then shows the row by its number.
        world.state.fault = ({ op }) => op === "create" ? { applied: crashed() } : undefined;
        setNavigatorOnLine(false);
        const { id } = await notes.create({ text: "typed" });
        setNavigatorOnLine(true);
        await offline.sync();
        const made = [...world.rows("notes").values()].find((row) => row.text === "typed")!;
        world.state.fault = ({ op }) => op === "create" ? crashed() : undefined;
        setNavigatorOnLine(false);
        await notes.update(id as number, { text: "older" });
        await notes.update(made.id as number, { text: "newer" });
        setNavigatorOnLine(true);
        await offline.sync();
        expect(world.rows("notes").get(String(made.id))).toMatchObject({ text: "typed" });

        world.state.fault = undefined;
        await offline.sync();
        expect(world.rows("notes").get(String(made.id))).toMatchObject({ text: "newer" });
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    });

    it("a refusal that may be over what it would have changed is not a refusal until it is gone", async () => {
        const { world, told, offline, failFor, waiting } = await queued(async (table) => {
            await table("teams").create({ name: "boom" });
            await table("posts").update("p1", { title: "needs the team" });
            await table("posts").update("p2", { title: "bad value" });
        });
        const forbidden = () => new CorabaseApiError("Not a member", { status: 403, code: "FORBIDDEN" });
        world.state.fault = ({ table, id }) => {
            if (table === "teams") return crashed();
            if (id === "p1" && world.rows("teams").size === 0) return forbidden();
            return id === "p2" ? refused() : undefined;
        };
        await offline.sync();
        // The value nobody will take is refused all the same.
        expect(told.map(([, data]) => data)).toEqual([{ title: "bad value" }]);
        expect(await waiting()).toEqual([expect.objectContaining({ name: "boom" }), { title: "needs the team" }]);

        world.state.fault = ({ id }) => id === "p1" && world.rows("teams").size === 0 ? forbidden() : undefined;
        await offline.sync();
        expect(world.rows("posts").get("p1")).toMatchObject({ title: "needs the team" });
        expect(told).toHaveLength(1);
        offline.dispose();
    });

    it("counts nothing while the server fails over everything, and saves it all afterwards", async () => {
        const { world, told, offline } = await queued(async (table) => {
            for (let i = 0; i < 6; i++) await table("posts").create({ title: `t${i}` });
            await table("notes").create({ text: "n" });
        }, { maxRetries: 2 });
        world.state.fault = () => crashed();
        for (let round = 0; round < 12; round++) {
            world.requests.length = 0;
            await offline.sync();
            // One write to each table, and a read of each.
            expect(world.requests.map(({ op, table }) => `${op} ${table}`)).toEqual(["create posts", "create notes", "find posts", "find notes"]);
        }
        expect((await offline.api.pending()).map(({ attempts }) => attempts)).toEqual(Array(7).fill(undefined));
        expect(told).toEqual([]);

        world.state.fault = undefined;
        expect(await offline.sync()).toEqual({ flushed: 7, remaining: 0 });
        offline.dispose();
    });

    it.each(["DATABASE_SCHEMA_STALE", "SCHEMA_DRIFT", "DB_PERMISSION_DENIED", "RELATION_MISCONFIGURED"])(
        "never counts %s, which is about the server, and lets the other tables' writes go", async (code) => {
            const { world, told, offline, failFor } = await queued(async (table) => {
                for (const title of ["boom 1", "boom 2", "boom 3"]) await table("posts").create({ title });
                await table("notes").create({ text: "fine" });
            }, { maxRetries: 2 });
            failFor((request) => request.includes("boom"), () => new CorabaseApiError("Not deployed right", { status: 500, code }));
            for (let i = 0; i < 12; i++) await offline.sync();
            expect(told).toEqual([]);
            expect(world.rows("notes").size).toBe(1);
            expect((await offline.api.pending()).map(({ attempts }) => attempts)).toEqual(Array(3).fill(undefined));

            world.state.fault = undefined;
            expect(await offline.sync()).toEqual({ flushed: 3, remaining: 0 });
            offline.dispose();
        }
    );

    it.each(["CSRF_REFUSED", "SIMULATION_READ_ONLY"])("keeps what is refused with %s, which is about where it was sent from", async (code) => {
        const { world, told, offline, failFor } = await queued(async (table) => {
            await table("posts").create({ title: "boom" });
            await table("notes").create({ text: "fine" });
        });
        failFor((request) => request.includes("boom"), () => new CorabaseApiError("Not from here", { status: 403, code }));
        for (let i = 0; i < 12; i++) await offline.sync();
        expect(told).toEqual([]);
        expect(world.rows("notes").size).toBe(1);
        expect(await offline.api.pending()).toEqual([expect.objectContaining({ lastError: "Not from here" })]);

        world.state.fault = undefined;
        expect(await offline.sync()).toEqual({ flushed: 1, remaining: 0 });
        offline.dispose();
    });

    it("counts it when another queued write goes through, without a read to find out", async () => {
        const { world, told, offline, failFor } = await queued(async (table) => {
            await table("posts").create({ title: "boom" });
            await table("notes").create({ text: "fine" });
            await table("posts").create({ title: "good" });
        }, { maxRetries: 1 });
        failFor((request) => request.includes("boom"));
        await offline.sync();
        expect(told).toHaveLength(1);
        expect(world.requests.map(({ op, table }) => `${op} ${table}`)).toEqual(["create posts", "create notes", "create posts"]);
        offline.dispose();
    });

    it("two that fail in one table do not keep a good one behind them for ever", async () => {
        const { world, told, offline, failFor } = await queued(async (table) => {
            for (const title of ["boom 1", "boom 2", "good"]) await table("posts").create({ title });
        }, { maxRetries: 2 });
        failFor((request) => request.includes("boom"));
        for (let i = 0; i < 4; i++) await offline.sync();
        expect(told).toHaveLength(2);
        expect([...world.rows("posts").values()].map((row) => row.title)).toContain("good");
        offline.dispose();
    });

    it("is given up on one at a time at most when reads are answered and no write is", async () => {
        const { world, told, offline, failFor } = await queued(async (table) => {
            for (let i = 0; i < 6; i++) await table("posts").create({ title: `t${i}` });
        });
        failFor(() => true);
        await offline.sync();
        expect(world.requests.map(({ op }) => op)).toEqual(["create", "find", "create"]);
        for (let i = 0; i < 4; i++) await offline.sync();
        expect(told).toHaveLength(1);
        expect((await offline.api.pending()).map(({ attempts }) => attempts)).toEqual(Array(5).fill(undefined));
        offline.dispose();
    });

    it("waits whole behind it when the server then turns out to be unavailable", async () => {
        const { world, offline, waiting } = await queued(async (table) => {
            for (const title of ["boom", "b", "c"]) await table("posts").create({ title });
        });
        world.state.fault = ({ op, data }) => op !== "create" ? undefined : JSON.stringify(data).includes("boom") ? crashed() : busy(503);
        await offline.sync();
        expect(world.requests.map(({ op }) => op)).toEqual(["create", "find", "create"]);
        expect(await waiting()).toHaveLength(3);
        offline.dispose();
    });

    it("in a batch, is told apart from the ones that are fine", async () => {
        const { world, told, offline, failFor } = await queued(async (table) => {
            for (const title of ["a", "boom", "c", "d"]) await table("posts").create({ title });
        }, { replayBatchSize: 10, maxRetries: 2 });
        failFor((request) => request.includes("boom"));
        await offline.sync();
        await offline.sync();
        const titles = [...world.rows("posts").values()].map((row) => row.title);
        expect(titles.sort()).toEqual(["a", "c", "d", "old", "old"]);
        expect(told).toHaveLength(1);
        offline.dispose();
    });
});
