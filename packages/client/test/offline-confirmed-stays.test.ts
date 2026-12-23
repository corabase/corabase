/**
 * What the server confirmed stays on screen until a read made since says otherwise.
 *
 * A cached list is the server's page as it was read, with the queued writes on
 * top. Once a write was sent it was in neither, until the next read: where that
 * failed, a saved row left the list, an edited one went back into a list it had
 * left, or to its old values, and a deleted one was there again.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { FindParams } from "@corabase/types";
import type { LiveResult } from "../src/offline";
import { runLocalQuery } from "../src/offline-query";
import { MemoryOfflineStore } from "../src/offline-store";
import type { TableClient } from "../src/table";
import { networkError, type Row } from "./support/offline-fake-server";
import { busy, connectTabs, offlineWorld, type OfflineWorld } from "./support/offline-world";

const settle = async (turns = 40) => { for (let i = 0; i < turns; i++) await new Promise<void>((resolve) => setImmediate(resolve)); };

type Posts = TableClient<Row>;
type View = "all" | "page" | "open" | "columns" | "openColumns";

const VIEWS: Record<View, FindParams<Row> | undefined> = {
    all: undefined,
    page: { orderBy: ["n", "asc"], limit: 2 },
    open: { where: { done: ["==", false] } },
    columns: { fields: ["title", "n"] },
    openColumns: { fields: ["title"], where: { done: ["==", false] } }
};
const NAMES = Object.keys(VIEWS) as View[];

interface Write {
    make: (posts: Posts) => Promise<unknown>;
    /** The titles each view has afterwards, and how many rows it says there are. */
    shows: Record<View, [titles: string[], total: number]>;
    /** Row 1 and row 3 on their own. */
    first: string | undefined;
    third: string;
}

const created: Write["shows"] = {
    all: [["a", "b", "c", "d", "new"], 5],
    page: [["a", "new"], 5],
    open: [["a", "b", "new"], 3],
    columns: [["a", "b", "c", "d", "new"], 5],
    openColumns: [["a", "b", "new"], 3]
};
const edited: Write["shows"] = {
    all: [["edited", "b", "c", "d"], 4],
    page: [["edited", "b"], 4],
    open: [["edited", "b"], 2],
    columns: [["edited", "b", "c", "d"], 4],
    openColumns: [["edited", "b"], 2]
};
const deleted: Write["shows"] = {
    all: [["b", "c", "d"], 3],
    page: [["b"], 3],
    open: [["b"], 1],
    columns: [["b", "c", "d"], 3],
    openColumns: [["b"], 1]
};
const NEW = { title: "new", n: 15, done: false };

const WRITES: Record<string, Write> = {
    "create": { make: (posts) => posts.create(NEW), shows: created, first: "a", third: "c" },
    "createMany": { make: (posts) => posts.createMany([NEW]), shows: created, first: "a", third: "c" },
    "update": { make: (posts) => posts.update(1, { title: "edited" }), shows: edited, first: "edited", third: "c" },
    "updateMany": { make: (posts) => posts.updateMany([{ id: 1, data: { title: "edited" } }]), shows: edited, first: "edited", third: "c" },
    "an upsert of a row that is there": { make: (posts) => posts.upsert({ id: 1, title: "edited", n: 10, done: false }), shows: edited, first: "edited", third: "c" },
    "an update out of a filter": {
        make: (posts) => posts.update(1, { done: true }),
        shows: { ...edited, all: [["a", "b", "c", "d"], 4], page: [["a", "b"], 4], open: [["b"], 1], columns: [["a", "b", "c", "d"], 4], openColumns: [["b"], 1] },
        first: "a", third: "c"
    },
    "an update into a filter": {
        make: (posts) => posts.update(3, { done: false }),
        shows: { ...edited, all: [["a", "b", "c", "d"], 4], page: [["a", "b"], 4], open: [["a", "b", "c"], 3], columns: [["a", "b", "c", "d"], 4], openColumns: [["a", "b", "c"], 3] },
        first: "a", third: "c"
    },
    "delete": { make: (posts) => posts.delete(1), shows: deleted, first: undefined, third: "c" },
    "deleteMany": { make: (posts) => posts.deleteMany([1]), shows: deleted, first: undefined, third: "c" }
};

let disconnect: () => void;
let world: OfflineWorld;
let store: MemoryOfflineStore;
const open: { offline: { dispose: () => void; sync: () => Promise<unknown> } }[] = [];
const tab = () => {
    const opened = world.tab({ store, crossTab: true });
    open.push(opened);
    return { ...opened, posts: opened.table("posts") };
};
const readsFail = ({ op }: { op: string }) => op === "find" || op === "findById" || op === "count" ? busy(503) : undefined;

const seededWorld = (firstId = 1) => {
    const seeded = offlineWorld({ serialIds: true });
    for (const [i, title] of ["a", "b", "c", "d"].entries()) seeded.rows("posts").set(String(firstId + i), { id: firstId + i, title, n: (i + 1) * 10, done: i > 1 });
    return seeded;
};

beforeEach(() => {
    disconnect = connectTabs();
    store = new MemoryOfflineStore();
    world = seededWorld();
});
afterEach(() => {
    for (const { offline } of open.splice(0)) offline.dispose();
    disconnect();
});

const lists = async (posts: Posts) => {
    const shown: Record<string, [unknown[], number | undefined]> = {};
    for (const view of NAMES) {
        const { data, meta } = await posts.find(VIEWS[view]);
        shown[view] = [data.map((row) => row.title), meta.total];
    }
    return shown;
};
const read = async (posts: Posts) => ({
    shown: await lists(posts),
    first: (await posts.findById(1))?.title,
    third: (await posts.findById(3))?.title
});

describe.each(Object.entries(WRITES))("%s, confirmed, and every read since has failed", (_name, { make, shows, first, third }) => {
    const expected = { shown: shows, first, third };

    it.each(["online", "queued"] as const)("made %s: is what lists, pages and rows show, here, in another tab and after a reload", async (how) => {
        const [here, there] = [tab(), tab()];
        for (const { posts } of [here, there]) await read(posts);
        const frames = new Map<View, LiveResult<Row>[]>(NAMES.map((view) => [view, []]));
        for (const view of NAMES) here.posts.observe(VIEWS[view], (result) => { frames.get(view)!.push(result); });
        await settle();

        world.state.fault = readsFail;
        if (how === "queued") world.state.online = false;
        for (const seen of frames.values()) seen.length = 0;
        await make(here.posts);
        if (how === "queued") {
            await settle();
            world.state.online = true;
            await here.offline.sync();
        }
        await settle();
        expect(world.applied).toHaveLength(1);
        expect(await lists(here.posts)).toEqual(shows);
        for (const view of NAMES) {
            // Never as before in between, and not only at the end.
            for (const { data, meta } of frames.get(view)!) expect([view, data.map((row) => row.title), meta.total]).toEqual([view, ...shows[view]]);
        }

        world.state.online = false;
        expect(await read(here.posts)).toEqual(expected);
        expect(await read(there.posts)).toEqual(expected);
        expect(await read(tab().posts)).toEqual(expected);
    });
});

describe("a read made since", () => {
    const titles = async (posts: Posts, params?: FindParams<Row>) => (await posts.find(params)).data.map((row) => row.title);

    it("has the last word: a row somebody else took out again is not shown", async () => {
        const { posts } = tab();
        await read(posts);
        world.state.fault = readsFail;
        await posts.create(NEW);
        await posts.update(3, { done: false });
        world.state.fault = undefined;
        world.rows("posts").delete("5");
        world.rows("posts").set("3", { id: 3, title: "c", n: 30, done: true });
        const now = await lists(posts);
        expect([now.all, now.open, now.openColumns]).toEqual([[["a", "b", "c", "d"], 4], [["a", "b"], 2], [["a", "b"], 2]]);

        world.state.online = false;
        expect(await lists(posts)).toEqual(now);
        expect(await lists(tab().posts)).toEqual(now);
    });

    it("sent before the write and answered after it does not take the row away", async () => {
        const { posts } = tab();
        await posts.find();
        let answer = () => {};
        world.state.answerGate = ({ op }) => op === "find" ? new Promise<void>((resolve) => { answer = resolve; }) : undefined;
        const late = posts.find();
        await settle();
        world.state.fault = readsFail;
        await posts.create(NEW);
        answer();
        expect((await late).data.map((row) => row.title)).toEqual(["a", "b", "c", "d", "new"]);
        world.state.online = false;
        expect(await titles(posts)).toEqual(["a", "b", "c", "d", "new"]);
        expect(await titles(tab().posts)).toEqual(["a", "b", "c", "d", "new"]);
    });

    it("knows a row that is on a later page: an edit of it does not put it on the first", async () => {
        const first: FindParams<Row> = { limit: 4 };
        const { posts } = tab();
        // Never read again: this answer is from before the row.
        await posts.find(VIEWS.open);
        await posts.create(NEW);
        expect(await titles(posts, first)).toEqual(["a", "b", "c", "d"]);
        world.state.fault = readsFail;
        await posts.update(5, { title: "renamed" });
        world.state.online = false;
        expect(await titles(posts, first)).toEqual(["a", "b", "c", "d"]);
        expect(await titles(posts, VIEWS.open)).toEqual(["a", "b", "renamed"]);
    });
});

it("an edit still queued on a row that was created and confirmed is shown on it", async () => {
    const { posts, offline } = tab();
    await read(posts);
    world.state.online = false;
    const { id } = await posts.create(NEW);
    await posts.update(id as number, { title: "new and edited" });
    world.state.fault = (request) => request.op === "update" ? busy(503) : readsFail(request);
    world.state.online = true;
    await offline.sync();
    await settle();
    world.state.online = false;
    expect(world.applied.map(({ op }) => op)).toEqual(["create"]);
    for (const { posts: shown } of [{ posts }, tab()]) {
        const { all, open: filtered, columns } = await lists(shown);
        expect([all, filtered, columns]).toEqual([
            [["a", "b", "c", "d", "new and edited"], 5], [["a", "b", "new and edited"], 3], [["a", "b", "c", "d", "new and edited"], 5]
        ]);
    }
});

it.each(["online", "queued"] as const)("a count taken before a write made %s counts it, here and after a reload", async (how) => {
    const where: FindParams<Row> = { where: { done: ["==", false] } };
    const count = async (posts: Posts) => [await posts.count(), await posts.count(where)];
    const { posts, offline } = tab();
    await read(posts);
    expect(await count(posts)).toEqual([4, 2]);
    world.state.fault = readsFail;
    if (how === "queued") world.state.online = false;
    await posts.create(NEW);
    await posts.createMany([{ ...NEW, done: true }]);
    await posts.update(1, { done: true });
    await posts.update(2, { title: "edited" });
    await posts.delete(3);
    if (how === "queued") {
        expect(await count(posts)).toEqual([5, 2]);
        world.state.online = true;
        await offline.sync();
    }
    world.state.online = false;
    expect(await count(posts)).toEqual([5, 2]);
    expect(await count(tab().posts)).toEqual([5, 2]);
});

describe("a tab open beside the one that writes, without realtime", () => {
    const beside = async () => {
        const shown: unknown[][] = [];
        const other = tab();
        other.posts.observe({ limit: 50 }, ({ data }) => { shown.push(data.map((row) => row.title).sort()); });
        await settle();
        return () => shown.at(-1);
    };

    it("shows a row created there, online and offline", async () => {
        const { posts } = tab();
        const shown = await beside();
        await posts.create(NEW);
        await settle();
        expect(shown()).toEqual(["a", "b", "c", "d", "new"]);
        world.state.online = false;
        await posts.create({ ...NEW, title: "offline" });
        await settle();
        expect(shown()).toEqual(["a", "b", "c", "d", "new", "offline"]);
    });

    it("shows, and sends, one queued there after that client was closed", async () => {
        const { posts, offline } = tab();
        await posts.find();
        const shown = await beside();
        world.state.online = false;
        offline.dispose();
        await posts.create(NEW);
        await settle();
        expect(shown()).toEqual(["a", "b", "c", "d", "new"]);
        world.state.online = true;
        await open.at(-1)?.offline.sync();
        expect([...world.rows("posts").values()].map((row) => row.title)).toEqual(["a", "b", "c", "d", "new"]);
    });
});

describe("a page, and what was written since it was read", () => {
    const first: FindParams<Row> = { orderBy: ["n", "asc"], limit: 2 };
    const second: FindParams<Row> = { ...first, offset: 2 };
    const write: Record<string, (posts: Posts) => Promise<unknown>> = {
        "a row on it is deleted": (posts) => posts.delete(1),
        "a row on it goes to its end": (posts) => posts.update(1, { n: 25 }),
        "a row on it leaves the query": (posts) => posts.update(1, { done: true }),
        "a row goes into its middle": (posts) => posts.create({ ...NEW, n: 15 }),
        "a row goes to its end, and one leaves": async (posts) => { await posts.delete(1); await posts.create({ ...NEW, n: 25 }); },
        "a row goes into its middle, and one leaves": async (posts) => { await posts.delete(1); await posts.create({ ...NEW, n: 15 }); },
        "a value that is not in its order is edited": (posts) => posts.update(2, { title: "edited" }),
        "all of the last rows are as they were": (posts) => posts.update(3, { title: "edited" }),
        "a row from a later page goes into it": (posts) => posts.update(4, { n: 5 }),
        "a row after it stays after it": (posts) => posts.update(4, { n: 35 }),
        "a row before it stays before it": (posts) => posts.update(1, { n: 12 }),
        "a row on it goes elsewhere on it": (posts) => posts.update(3, { n: 35 }),
        "a later row is renamed": (posts) => posts.update(4, { title: "0" })
    };
    const open = { where: { done: ["==", false] } } satisfies FindParams<Row>;
    const complete: FindParams<Row> = { ...first, limit: 10 };

    it.each<[string, string, FindParams<Row>, partial: boolean]>([
        ["a row on it is deleted", "the first", first, true],
        ["a row on it goes to its end", "the first", first, true],
        ["a row on it leaves the query", "the first", { ...first, ...open, limit: 1 }, true],
        ["a row goes to its end, and one leaves", "the first", first, true],
        ["a row on it is deleted", "a projected", { ...first, fields: ["n"] }, true],
        ["a row on it is deleted", "the second", second, true],
        ["a row goes into its middle", "the second", second, true],
        ["a row goes into its middle", "the first", first, false],
        ["a row goes into its middle, and one leaves", "the first", first, false],
        ["a value that is not in its order is edited", "the first", first, false],
        ["a value that is not in its order is edited", "the second", second, false],
        ["all of the last rows are as they were", "the second", second, false],
        ["a row from a later page goes into it", "the first", first, true],
        ["a row from a later page goes into it", "a projected", { ...first, fields: ["n"] }, true],
        ["a row from a later page goes into it", "the second", { ...second, limit: 1 }, true],
        ["a row after it stays after it", "the first", first, false],
        ["a row after it stays after it", "the second", { ...second, limit: 1, offset: 1 }, false],
        ["a row before it stays before it", "the second", second, false],
        ["a row on it goes elsewhere on it", "the second", second, false],
        ["a later row is renamed", "a projected, by its texts,", { orderBy: ["title", "asc"], fields: ["title"], limit: 2 }, true],
        ["a row goes into its middle", "an unordered", { limit: 2 }, true],
        ["a row on it is deleted", "a complete", complete, false],
        ["a row on it goes to its end", "a complete", complete, false]
    ])("%s: %s page says whether a row may be missing", async (what, _page, params, partial) => {
        const { posts, offline } = tab();
        await posts.find();
        const page = async () => {
            const shown: LiveResult<Row>[] = [];
            const stop = posts.observe(params, (result) => { shown.push(result); });
            await settle();
            stop();
            const result = shown.at(-1);
            const now = runLocalQuery([...world.rows("posts").values()], params).data.map((row) => row.title);
            return { partial: result?.partial, isTheServers: JSON.stringify(result?.data.map((row) => row.title)) === JSON.stringify(now) };
        };
        if (params.fields) await posts.find(params);
        expect((await page()).partial).toBe(false);
        world.state.online = false;
        await write[what](posts);
        expect((await page()).partial).toBe(partial);
        world.state.online = true;
        world.state.fault = readsFail;
        await offline.sync();
        const confirmed = await page();
        expect(confirmed.partial).toBe(partial);
        if (!partial) expect(confirmed.isTheServers).toBe(true);
    });
});

describe("an open list, told of a page that may miss a row", () => {
    const params: FindParams<Row> = { orderBy: ["n", "asc"], limit: 2 };

    it("hears of it, and of its end as soon as the page is read", async () => {
        const { posts } = tab();
        await posts.find();
        const heard: (boolean | undefined)[] = [];
        posts.observe(params, ({ partial }) => { if (partial !== heard.at(-1)) heard.push(partial); });
        await settle();
        await posts.update(2, { n: 25 });
        await settle();
        // The first is this device's own answer.
        expect(heard).toEqual([true, false, true]);
        await posts.find(params);
        await settle();
        expect(heard).toEqual([true, false, true, false]);
    });
});

describe("a count over a range, taken before writes that are queued", () => {
    const at = (day: number, ms = "000") => `2026-08-0${day}T00:00:00.${ms}Z`;
    const ranges: [string, FindParams<Row>, before: number, after: number][] = [
        ["of numbers, <", { where: { n: ["<", 20] } }, 1, 3],
        ["of numbers, <=", { where: { n: ["<=", 20] } }, 2, 3],
        ["of numbers, >", { where: { n: [">", 20] } }, 2, 0],
        ["of numbers, >= and < with a text", { where: { n: [[">=", "20"], ["<", "35"]] } }, 2, 0],
        ["of numbers, in a condition", { logical: { type: "or", conditions: [{ column: "n", operator: "<", value: 15 }, { column: "n", operator: ">", value: 35 }] } }, 2, 2],
        ["of instants, by a date", { where: { at: [">=", new Date(at(3))] } }, 2, 1],
        ["of instants, by a text without the milliseconds", { where: { at: [">", "2026-08-02T00:00:00Z"] } }, 2, 2],
        ["of days", { where: { day: ["<", "2026-08-03"] } }, 2, 3]
    ];
    const write = async (posts: Posts) => {
        await posts.create({ title: "new", n: 15, at: at(1), day: "2026-08-01" });
        await posts.update(2, { n: 5, at: at(2, "500") });
        await posts.updateMany([{ id: 3, data: { n: null, day: null } }]);
        await posts.delete(4);
    };
    const start = async (params: FindParams<Row>) => {
        for (const [id, n] of [[1, 10], [2, 20], [3, 30], [4, 40]]) {
            world.rows("posts").set(String(id), { id, title: "abcd"[id - 1], n, at: at(id), day: at(id).slice(0, 10) });
        }
        const opened = tab();
        await opened.posts.find();
        const before = await opened.posts.count(params);
        world.state.online = false;
        await write(opened.posts);
        return { ...opened, before };
    };

    it.each(ranges)("%s, moves with them", async (_what, params, before, after) => {
        const opened = await start(params);
        expect([opened.before, await opened.posts.count(params)]).toEqual([before, after]);
        world.state.online = true;
        world.state.fault = readsFail;
        await opened.offline.sync();
        world.state.online = false;
        expect(await opened.posts.count(params)).toBe(after);
    });

    it.each<[string, FindParams<Row>]>([
        ["of texts, which the database orders by its collation", { where: { title: [">", "b"] } }],
        ["of texts, by a number", { where: { title: ["<", 10] } }],
        ["of instants, by a day whose time zone is the server's", { where: { at: ["<", "2026-08-03"] } }]
    ])("%s, stays the server's", async (_what, params) => {
        const { before, posts } = await start(params);
        expect(await posts.count(params)).toBe(before);
    });
});

it("a read served before another tab's write, in the same millisecond, does not undo it", async () => {
    const [reader, writer] = [tab(), tab()];
    const columns: FindParams<Row> = { fields: ["title"] };
    await writer.posts.find();
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 1_000);
    try {
        for (let i = 0; i < 5; i++) await reader.posts.find();
        let answer: () => void = () => undefined;
        const held = new Promise<void>((resolve) => { answer = resolve; });
        world.state.answerGate = ({ op }) => op === "find" ? held : undefined;
        const read = reader.posts.find(columns);
        await settle();
        await writer.posts.update(1, { title: "written" });
        await settle();
        answer();
        await read;
        world.state.online = false;
        expect((await reader.posts.find(columns)).data.map((row) => row.title)).toEqual(["written", "b", "c", "d"]);
    } finally {
        now.mockRestore();
    }
});

/**
 * Two tabs of one user, whom nobody else writes with, so what every list has to
 * show is known at each step: what was written, whatever was read since.
 */
describe("two tabs writing, with reads that fail as they please", () => {
    const SEEDS = 120;
    const FULL = ["all", "open", "columns", "openColumns"] as const;

    const play = async (seed: number) => {
        let state = seed * 7919 + 1;
        const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
        const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)];
        const mine = new Map<string | number, Row>([...world.rows("posts").values()].map((row) => [row.id as number, { ...row }]));
        const log: string[] = [];
        const shown = new Map<string, LiveResult<Row>>();
        const watched = () => {
            const opened = tab();
            const name = `tab ${open.length}`;
            for (const view of FULL) opened.posts.observe(VIEWS[view], (result) => { shown.set(`${name} ${view}`, result); });
            return { ...opened, name };
        };
        const tabs = [watched(), watched()];
        await settle();
        const fault = () => pick([undefined, busy(503), networkError()]);
        world.state.fault = ({ op }) => {
            if (op === "find" || op === "findById") return fault();
            // A create whose answer was lost and a read then has is there twice until it is sent again.
            return !op.startsWith("create") && random() < 0.15 ? "lost" : undefined;
        };

        for (let step = 0; step < 14; step++) {
            const at = Math.floor(random() * 2);
            const { posts, offline, name } = tabs[at];
            const id = pick([...mine.keys()]);
            const row = { title: `t${step}`, n: step, done: random() < 0.5 };
            const act = pick(["create", "create", "createMany", "update", "update", "updateMany", "upsert", "delete", "offline", "online", "sync", "reload"]);
            log.push(`${name} ${act}${["update", "updateMany", "upsert", "delete"].includes(act) ? ` ${id}` : ""} ${JSON.stringify(row)}`);
            if (act === "create") mine.set((await posts.create(row)).id as number, row);
            else if (act === "createMany") mine.set((await posts.createMany([row]))[0].id as number, row);
            else if (act === "offline" || act === "online") world.state.online = act === "online";
            else if (act === "sync") await offline.sync();
            else if (act === "reload") {
                offline.dispose();
                for (const view of FULL) shown.delete(`${name} ${view}`);
                tabs[at] = watched();
            } else if (id !== undefined) {
                if (act === "delete") {
                    await posts.delete(id);
                    mine.delete(id);
                } else {
                    if (act === "update") await posts.update(id, row);
                    else if (act === "updateMany") await posts.updateMany([{ id, data: row }]);
                    else await posts.upsert({ ...row, id });
                    mine.set(id, { ...mine.get(id), ...row });
                }
            }
            await settle();
            for (const { name: on } of tabs) {
                for (const view of FULL) {
                    const rows = [...mine.values()].filter((held) => !view.startsWith("open") || held.done === false).map((held) => String(held.title)).sort();
                    const result = shown.get(`${on} ${view}`);
                    const has = [result?.data.map((held) => String(held.title)).sort(), result?.meta.total];
                    expect({ seed, on, view, has, log }).toEqual({ seed, on, view, has: [rows, rows.length], log });
                }
            }
        }
    };

    it.each(Array.from({ length: SEEDS / 20 }, (_, i) => i * 20))("shows what was written, from seed %i", async (from) => {
        for (let seed = from; seed < from + 20; seed++) {
            store = new MemoryOfflineStore();
            // Far from the numbers the server gives out.
            world = seededWorld(101);
            await play(seed);
            for (const { offline } of open.splice(0)) offline.dispose();
        }
    });
});
