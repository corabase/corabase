/**
 * Rows created offline in a table that numbers them: `integer`,
 * `generatedByDefaultAsIdentity()`. Postgres takes an id that comes with a row
 * as that row's own, so a temporary one was refused, and the row was lost.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { offlineWorld, type WorldOptions } from "./support/offline-world";
import type { OfflineConfig } from "../src/offline";

afterEach(restoreNavigator);

function setup(world: WorldOptions = {}, config: OfflineConfig = {}) {
    const server = offlineWorld({ serialIds: true, ...world });
    const told: unknown[] = [];
    const tab = server.tab({ syncIntervalMs: 0, onSyncError: (error) => told.push(error.message), ...config });
    const offline = async (write: () => Promise<unknown>) => {
        setNavigatorOnLine(false);
        await write();
        setNavigatorOnLine(true);
    };
    const stored = (table = "posts") => [...server.rows(table).values()].map(({ id, title }) => [id, title]);
    const sent = () => server.requests.filter(({ op }) => op.startsWith("create")).map(({ op, data, key }) => ({ op, data, key }));
    return { server, told, ...tab, posts: tab.table("posts"), typed: offline, stored, sent };
}
/** The table was read on this device, so its rows are known to be numbered. */
const known = async ({ server, posts }: ReturnType<typeof setup>) => {
    server.rows("posts").set("900", { id: 900, title: "first" });
    await posts.find();
};

describe.each([
    ["known to be numbered", known],
    ["never read on this device", async () => {}]
])("a row created offline in a table %s", (_name, before) => {
    it.each([false, true])("is stored, under the number the server gives it (errors quote values: %s)", async (verbose) => {
        const world = setup({ verbose });
        await before(world);
        const { posts, typed, offline, stored, told } = world;
        await typed(async () => {
            await posts.create({ title: "a" });
            await posts.createMany([{ title: "b" }, { title: "c" }]);
        });
        await offline.sync();
        expect(stored().filter(([, title]) => title !== "first")).toEqual([[1, "a"], [2, "b"], [3, "c"]]);
        expect((await posts.find({ orderBy: ["id", "asc"] })).data.map((row) => row.title)).toEqual(expect.arrayContaining(["a", "b", "c"]));
        expect(await offline.api.pending()).toEqual([]);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("is stored once when its answers are lost", async () => {
        const world = setup({}, { replayBatchSize: 5 });
        await before(world);
        const { server, posts, typed, offline, stored, told } = world;
        await typed(async () => {
            for (const title of ["a", "b"]) await posts.create({ title });
        });
        // Every request that is carried out loses its answer the first time.
        const lost = new Set<string>();
        server.state.fault = ({ key }) => key !== undefined && !lost.has(key) && lost.add(key) ? "lost" : undefined;
        for (let i = 0; i < 8; i++) await offline.sync();
        expect(stored().filter(([, title]) => title !== "first")).toEqual([[1, "a"], [2, "b"]]);
        expect(await offline.api.pending()).toEqual([]);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("is stored once when it was sent online and only its answer was lost, or it never arrived", async () => {
        const world = setup();
        await before(world);
        const { server, posts, offline, stored, told } = world;
        server.state.fault = ({ op }) => op === "create" ? "lost" : undefined;
        await posts.create({ title: "arrived" });
        server.state.fault = undefined;
        await offline.sync();
        server.state.online = false;
        await posts.create({ title: "did not" });
        server.state.online = true;
        await offline.sync();
        expect(stored().filter(([, title]) => title !== "first")).toEqual([[1, "arrived"], [2, "did not"]]);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("is refused over another of its values like any other row, once", async () => {
        const world = setup();
        await before(world);
        const { server, posts, typed, offline, stored, told } = world;
        await typed(() => posts.create({ title: "bad" }));
        // Worded as in production, where the value is not said.
        server.state.fault = ({ data }) => JSON.stringify(data ?? null).includes("bad")
            ? new CorabaseApiError("Invalid data format in \"posts\".", { status: 400, code: "PG_22P02" }) : undefined;
        await offline.sync();
        await offline.sync();
        expect(stored().filter(([, title]) => title !== "first")).toEqual([]);
        expect(told).toEqual(["Invalid data format in \"posts\"."]);
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    });
});

describe("the id of a row created offline", () => {
    it("is sent when the app gave it, a negative number too", async () => {
        const world = setup();
        await known(world);
        const { posts, typed, offline, stored, told, sent } = world;
        await typed(async () => {
            await posts.create({ title: "a" }, -7);
            await posts.create({ id: 41, title: "b" });
            await posts.createMany([{ id: -1_797_965_554, title: "c" }, { title: "d" }]);
        });
        await offline.sync();
        expect(stored().slice(1)).toEqual([[-7, "a"], [41, "b"], [-1_797_965_554, "c"], [1, "d"]]);
        expect(sent().at(-1)?.data).toEqual([{ id: -1_797_965_554, title: "c" }, { title: "d" }]);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("is sent once, and kept, when the table has such ids", async () => {
        const { posts, typed, offline, sent } = setup({ serialIds: false });
        let row: Row | undefined;
        await typed(async () => { row = await posts.create({ title: "a" }); });
        await offline.sync();
        expect(sent()).toEqual([{ op: "create", data: { id: row?.id, title: "a" }, key: expect.any(String) }]);
        offline.dispose();
    });

    it("is not left out over a value that is quoted and is not the id", async () => {
        const { server, posts, typed, offline, sent, told } = setup({ serialIds: false });
        await typed(() => posts.create({ title: "a", at: "nope" }));
        server.state.fault = ({ op }) => op === "create"
            ? new CorabaseApiError("Invalid data format in \"posts\": invalid input syntax for type uuid: \"nope\".", { status: 400, code: "PG_22P02" }) : undefined;
        await offline.sync();
        expect(sent()).toHaveLength(1);
        expect(told).toHaveLength(1);
        offline.dispose();
    });

    it("is not asked for when the table makes every id itself", async () => {
        const { server, posts, typed, offline, stored, told } = setup();
        server.state.fault = ({ op, data }) => op === "create" && JSON.stringify(data).includes("\"id\"")
            ? new CorabaseApiError("Internal Server Error", { status: 500, code: "INTERNAL_ERROR", details: { dbCode: "428C9" } }) : undefined;
        await typed(() => posts.create({ title: "a" }));
        await offline.sync();
        expect(stored()).toEqual([[1, "a"]]);
        expect(told).toEqual([]);
        offline.dispose();
    });
});

it("deletes the other rows of a batch with one the server never took", async () => {
    const world = setup();
    await known(world);
    const { server, posts, typed, offline, stored, told } = world;
    server.state.fault = ({ op, data }) => op === "create" && JSON.stringify(data).includes("bad")
        ? new CorabaseApiError("Unknown field", { status: 400, code: "BAD_REQUEST" }) : undefined;
    await typed(async () => {
        const { id } = await posts.create({ title: "bad" });
        await posts.deleteMany([id as number, 900]);
    });
    await offline.sync();
    expect(stored()).toEqual([]);
    expect(told).toEqual(["Unknown field"]);
    offline.dispose();
});

describe("an edit that names the row it is made to", () => {
    it.each([["known to be numbered", known], ["never read on this device", async () => {}]])(
        "is sent with the row's number, in a table %s", async (_name, before) => {
            const world = setup({ references: { posts: { root: "posts" } } });
            await before(world);
            const { server, posts, typed, offline, told } = world;
            await typed(async () => {
                const row = await posts.create({ title: "a" });
                await posts.update(row.id as number, { ...row, title: "b" });
                await posts.update(row.id as number, { root: row.id });
            });
            // Values alone still go out with the create.
            expect(await offline.api.pending()).toHaveLength(2);
            await offline.sync();
            expect(server.rows("posts").get("1")).toEqual({ id: 1, title: "b", root: 1 });
            expect(told).toEqual([]);
            offline.dispose();
        });
});
