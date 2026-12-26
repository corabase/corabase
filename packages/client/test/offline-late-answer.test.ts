/**
 * A read answered before a change, and delivered after the change is known.
 *
 * The change came over realtime, or was the user's own save or delete; then the
 * older answer arrived, went over it, and stayed on screen until something else
 * happened to the table. What the client was told last is what it shows, and an
 * answer that was overtaken is asked for again.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError, type FindParams, type FindResult } from "@corabase/types";
import { OfflineManager, type LiveResult } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import { runLocalQuery } from "../src/offline-query";
import { fakeTableClient } from "./support/fake-table";
import { networkError, type Row } from "./support/offline-fake-server";
import { connectTabs } from "./support/offline-world";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type Id = string | number;

/**
 * One table with realtime. What a request is answered is decided at the server
 * and takes its time on the way back; each socket delivers in order.
 */
function lateServer() {
    const rows = new Map<string, Row>();
    const requests: string[] = [];
    const subscriptions = new Set<() => void>();
    const answered = new Map<string, unknown>();
    const state = {
        online: true,
        /** How long a request takes to get there, and its answer to get back. */
        travel: (_op: string): [number, number] => [0, 0],
        frame: () => 0,
        /** How long a subscription waits for more changes before it reads its query again. */
        gather: 0,
        fault: (_op: string): Error | undefined => undefined
    };
    let version = 0;
    let serial = 100;
    const notFound = () => new CorabaseApiError("Not found", { status: 404, code: "NOT_FOUND" });
    const send = () => { for (const subscription of [...subscriptions]) subscription(); };
    const put = (id: Id, data: Row): Row => {
        const row = { ...rows.get(String(id)), ...data, id, v: ++version };
        rows.set(String(id), row);
        return row;
    };
    /** Changes made by somebody else, which no request here answers. */
    const others = {
        put: (id: Id, data: Row) => { put(id, data); send(); },
        remove: (id: Id) => { rows.delete(String(id)); send(); }
    };
    const serve = async <T>(op: string, run: () => T, key?: string): Promise<T> => {
        requests.push(op);
        if (!state.online) {
            await wait(1);
            throw networkError();
        }
        const [there, back] = state.travel(op);
        await wait(there);
        const fault = state.fault(op);
        if (fault) throw fault;
        let answer: T;
        if (key !== undefined && answered.has(key)) answer = answered.get(key) as T;
        else {
            answer = structuredClone(run());
            if (key !== undefined) answered.set(key, answer);
        }
        await wait(back);
        return structuredClone(answer);
    };
    const write = <T>(op: string, run: () => T, key?: string) => serve(op, () => {
        const result = run();
        send();
        return result;
    }, key);
    const subscribe = <T>(read: () => T, onUpdate: (value: T) => void): () => void => {
        let last = Promise.resolve();
        let sent: string | undefined;
        let gathering = false;
        const deliver = () => {
            gathering = false;
            const value = structuredClone(read());
            // As the server: what reads the same as last time is not sent again.
            const said = JSON.stringify(value) ?? "none";
            if (said === sent) return;
            sent = said;
            const arrives = wait(state.frame());
            last = last.then(() => arrives).then(() => { if (subscriptions.has(subscription)) onUpdate(value); });
        };
        const subscription = () => {
            if (state.gather === 0) deliver();
            else if (!gathering) {
                gathering = true;
                setTimeout(deliver, state.gather);
            }
        };
        subscriptions.add(subscription);
        deliver();
        return () => { subscriptions.delete(subscription); };
    };
    const page = (params?: FindParams): FindResult<Row> => {
        const { data, meta } = runLocalQuery([...rows.values()], params);
        const columns = params?.fields && ["id", ...params.fields];
        return { data: columns ? data.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]]))) : data, meta };
    };
    const change = (id: Id, data: Row): Row => {
        if (!rows.has(String(id))) throw notFound();
        return put(id, data);
    };
    const client = fakeTableClient<Row>({
        find: (params) => serve("find", () => page(params)),
        findById: (id) => serve("findById", () => rows.get(String(id))),
        create: (data: Row, id, options) => write("create", () => put(id ?? (data.id as Id | undefined) ?? ++serial, data), options?.idempotencyKey),
        createMany: (data, options) => write("createMany", () => data.map((row) => put(row.id as Id ?? ++serial, row)), options?.idempotencyKey),
        update: (id, data, options) => write("update", () => change(id, data), options?.idempotencyKey),
        updateMany: (updates, options) => write("updateMany", () => {
            if (updates.some(({ id }) => !rows.has(String(id)))) throw notFound();
            return updates.map(({ id, data }) => change(id, data));
        }, options?.idempotencyKey),
        delete: (id, options) => write("delete", () => { if (!rows.delete(String(id))) throw notFound(); }, options?.idempotencyKey),
        deleteMany: (ids, options) => write("deleteMany", () => {
            if (ids.some((id) => !rows.has(String(id)))) throw notFound();
            for (const id of ids) rows.delete(String(id));
        }, options?.idempotencyKey),
        listen: (params, onUpdate) => subscribe(() => page(params), onUpdate),
        listenById: (id, onUpdate) => subscribe(() => rows.get(String(id)), onUpdate)
    });
    return { rows, requests, state, others, page, client };
}

describe("an answer that something newer overtook", () => {
    let server: ReturnType<typeof lateServer>;
    let open: OfflineManager[];

    beforeEach(() => {
        jest.useFakeTimers();
        server = lateServer();
        open = [];
        server.others.put("1", { title: "before", state: "open" });
    });
    afterEach(() => {
        for (const offline of open) offline.dispose();
        jest.restoreAllMocks();
        jest.useRealTimers();
    });
    const tab = (config: ConstructorParameters<typeof OfflineManager>[0] = {}) => {
        const offline = new OfflineManager({ store: new MemoryOfflineStore(), ...config }, () => server.client);
        open.push(offline);
        return { offline, posts: offline.wrap<Row>("posts", server.client) };
    };
    const titles = (result: LiveResult<Row> | undefined) => result?.data.map((row) => row.title);
    const LATE = 500;
    const realtime = { limit: 20 };

    describe.each([
        ["a change", () => server.others.put("1", { title: "after" }), ["after"]],
        ["a new row", () => server.others.put("2", { title: "new", state: "open" }), ["before", "new"]],
        ["a delete", () => server.others.remove("1"), []],
        ["a row that left the filter", () => server.others.put("1", { state: "closed" }), []]
    ])("%s delivered by realtime", (_, change, expected) => {
        it("stays in the list", async () => {
            const { posts } = tab();
            server.state.travel = (op) => [0, op === "find" ? LATE : 0];
            const shown: unknown[] = [];
            posts.observe({ where: { state: ["==", "open"] } }, (result) => { shown.push(titles(result)); });
            await jest.advanceTimersByTimeAsync(50);
            change();
            await jest.advanceTimersByTimeAsync(10_000);
            expect(shown).toEqual([["before"], expected]);
        });
    });

    describe("the user's own edit of a limited page that realtime shows", () => {
        const params: FindParams = { orderBy: ["n", "asc"], limit: 2 };
        const start = async () => {
            for (let i = 1; i <= 4; i++) server.others.put(String(i), { title: `row ${i}`, state: "open", n: i * 10 });
            const { posts } = tab();
            let latest: LiveResult<Row> | undefined;
            posts.observe(params, (result) => { latest = result; });
            void posts.find();
            await jest.advanceTimersByTimeAsync(50);
            server.requests.length = 0;
            return { posts, page: () => [latest?.data.map((row) => row.n), latest?.partial] };
        };

        it.each([
            ["before the write is answered", 0, 50],
            ["after it", 50, 0]
        ])("is on it for certain once the frame is there, %s", async (_when, frame, answer) => {
            const { posts, page } = await start();
            server.state.frame = () => frame;
            server.state.travel = () => [0, answer];
            void posts.update("2", { n: 25 });
            await jest.advanceTimersByTimeAsync(2_000);
            expect(page()).toEqual([[10, 25], false]);
            void posts.update("4", { n: 5 });
            await jest.advanceTimersByTimeAsync(2_000);
            expect(page()).toEqual([[5, 10], false]);
            // An answer that a frame overtook has the query read anyway.
            if (frame > answer) expect(server.requests).toEqual(["update", "update"]);
        });

        it("is not for certain by a frame that leaves out what the page is ordered by", async () => {
            const { posts } = await start();
            let latest: LiveResult<Row> | undefined;
            posts.observe({ ...params, fields: ["title"] }, (result) => { latest = result; });
            await jest.advanceTimersByTimeAsync(50);
            expect(latest?.partial).toBe(false);
            server.state.fault = (op) => op === "find" ? networkError() : undefined;
            void posts.update("2", { n: 25 });
            await jest.advanceTimersByTimeAsync(2_000);
            expect(latest?.partial).toBe(true);
        });

        it("is not for certain by a frame that was on its way before it", async () => {
            const { posts, page } = await start();
            server.state.frame = () => 100;
            server.others.put("1", { title: "changed" });
            server.state.frame = () => 400;
            void posts.update("2", { n: 25 });
            await jest.advanceTimersByTimeAsync(50);
            expect(page()).toEqual([[10, 25], true]);
            server.state.travel = () => [0, 100];
            await jest.advanceTimersByTimeAsync(60);
            expect([page(), server.requests]).toEqual([[[10, 20], true], ["update", "find"]]);
            await jest.advanceTimersByTimeAsync(1_000);
            expect(page()).toEqual([[10, 25], false]);
        });
    });

    it("the same for one row", async () => {
        const { posts } = tab();
        server.state.travel = () => [0, LATE];
        const shown: unknown[] = [];
        posts.observeById("1", (row) => { shown.push(row?.title); });
        await jest.advanceTimersByTimeAsync(50);
        server.others.put("1", { title: "after" });
        await jest.advanceTimersByTimeAsync(50);
        server.others.remove("1");
        await jest.advanceTimersByTimeAsync(10_000);
        expect(shown).toEqual(["before", "after", undefined]);
    });

    it.each([
        ["update", ["mine"]],
        ["updateMany", ["mine"]],
        ["delete", []],
        ["deleteMany", []],
        ["create", ["before", "mine"]]
    ])("the user's own %s, with realtime off, is not undone by a list that was asked for before it", async (kind, expected) => {
        const { posts } = tab();
        let latest: LiveResult<Row> | undefined;
        posts.observe(realtime, (result) => { latest = result; }, undefined, { realtime: false });
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = (op) => [0, op === "find" ? LATE : 0];
        void posts.find(realtime);
        void posts.find();
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = () => [0, 0];
        if (kind === "update") await Promise.all([posts.update("1", { title: "mine" }), jest.advanceTimersByTimeAsync(5)]);
        else if (kind === "updateMany") await Promise.all([posts.updateMany([{ id: "1", data: { title: "mine" } }]), jest.advanceTimersByTimeAsync(5)]);
        else if (kind === "delete") await Promise.all([posts.delete("1"), jest.advanceTimersByTimeAsync(5)]);
        else if (kind === "deleteMany") await Promise.all([posts.deleteMany(["1"]), jest.advanceTimersByTimeAsync(5)]);
        else await Promise.all([posts.create({ title: "mine" }, "2"), jest.advanceTimersByTimeAsync(5)]);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(titles(latest)).toEqual(expected);
        const [row] = await Promise.all([posts.findById("1"), jest.advanceTimersByTimeAsync(5)]);
        expect(row?.title).toBe(kind.startsWith("delete") ? undefined : kind === "create" ? "before" : "mine");
    });

    it("a frame from before the user's own create does not take it away, while no read gets through", async () => {
        const { posts } = tab();
        const shown: unknown[] = [];
        posts.observe(realtime, (result) => { shown.push(titles(result)); });
        await jest.advanceTimersByTimeAsync(50);
        server.state.fault = (op) => op === "find" ? new CorabaseApiError("Busy", { status: 503 }) : undefined;
        server.state.frame = () => LATE;
        server.others.put("1", { title: "changed" });
        await jest.advanceTimersByTimeAsync(LATE / 2);
        shown.length = 0;
        await Promise.all([posts.create({ title: "mine" }, "2"), jest.advanceTimersByTimeAsync(5)]);
        for (let i = 0; i < 40; i++) await jest.advanceTimersByTimeAsync(100);
        const last = shown.indexOf(shown.find((page) => (page as string[])[0] === "changed"));
        expect(shown).toEqual(shown.map((_, i) => [i < last ? "before" : "changed", "mine"]));
        expect(last).toBeGreaterThan(0);
    });

    it("of another tab's save does not bring back what this tab has deleted since", async () => {
        const disconnect = connectTabs();
        try {
            const store = new MemoryOfflineStore();
            const [first, second] = [tab({ store, crossTab: true }), tab({ store, crossTab: true })];
            let latest: LiveResult<Row> | undefined;
            first.posts.observe(realtime, (result) => { latest = result; }, undefined, { realtime: false });
            await Promise.all([second.posts.find(realtime), jest.advanceTimersByTimeAsync(50)]);
            server.state.travel = (op) => [0, op === "updateMany" ? LATE : 0];
            void second.posts.updateMany([{ id: "1", data: { title: "mine" } }]);
            await jest.advanceTimersByTimeAsync(50);
            // The list is read again after the delete, and the server has no time for it.
            let failures = 1;
            server.state.fault = (op) => op === "find" && failures-- > 0 ? new CorabaseApiError("Busy", { status: 503 }) : undefined;
            void first.posts.delete("1");
            // In steps: what the last timer sets off is not waited for.
            for (let i = 0; i < 40; i++) await jest.advanceTimersByTimeAsync(500);
            expect(titles(latest)).toEqual([]);
        } finally {
            disconnect();
        }
    });

    it("is asked for again, so what else had changed by then is not missed", async () => {
        const { posts } = tab();
        let latest: LiveResult<Row> | undefined;
        posts.observe(realtime, (result) => { latest = result; }, undefined, { realtime: false });
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = (op) => [0, op === "find" ? LATE : 0];
        void posts.find(realtime);
        await jest.advanceTimersByTimeAsync(50);
        const save = posts.update("1", { title: "mine" });
        server.others.put("2", { title: "theirs" });
        await jest.advanceTimersByTimeAsync(10_000);
        await save;
        expect(titles(latest)).toEqual(["mine", "theirs"]);
        expect(server.requests.filter((op) => op === "find")).toHaveLength(3);
    });

    it("is asked for again after the server had no time for that either", async () => {
        const { posts } = tab();
        let latest: LiveResult<Row> | undefined;
        posts.observe(realtime, (result) => { latest = result; }, undefined, { realtime: false });
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = (op) => [0, op === "find" ? LATE : 0];
        void posts.find(realtime);
        await jest.advanceTimersByTimeAsync(50);
        let failures = 2;
        server.state.fault = (op) => op === "find" && failures-- > 0 ? new CorabaseApiError("Busy", { status: 503 }) : undefined;
        const save = posts.update("1", { title: "mine" });
        server.others.put("2", { title: "theirs" });
        await jest.advanceTimersByTimeAsync(20_000);
        await save;
        expect(titles(latest)).toEqual(["mine", "theirs"]);
    });

    it("is not asked for more often than the server can answer while the table keeps changing", async () => {
        const { posts } = tab();
        posts.observe(realtime, () => undefined, undefined, { realtime: false });
        posts.listenById("1", () => undefined);
        server.state.travel = () => [0, 100];
        await jest.advanceTimersByTimeAsync(500);
        const before = server.requests.length;
        void posts.find(realtime);
        for (let i = 0; i < 600; i++) {
            server.others.put("1", { title: `change ${i}` });
            await jest.advanceTimersByTimeAsync(50);
        }
        // Half a minute.
        expect(server.requests.length - before).toBeLessThan(15);
    });

    it("is dropped when the same list has been answered since, whichever comes first", async () => {
        const { posts } = tab();
        let latest: LiveResult<Row> | undefined;
        posts.observe(realtime, (result) => { latest = result; }, undefined, { realtime: false });
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = () => [0, LATE];
        void posts.find(realtime);
        await jest.advanceTimersByTimeAsync(50);
        server.others.put("1", { title: "after" });
        server.others.put("2", { title: "new" });
        server.state.travel = () => [0, 0];
        void posts.find(realtime);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(titles(latest)).toEqual(["after", "new"]);
        expect(server.requests.filter((op) => op === "find")).toHaveLength(3);
    });

    it("gives findById() the version of the row it hands over", async () => {
        const { posts } = tab();
        await Promise.all([posts.find(), jest.advanceTimersByTimeAsync(5)]);
        server.state.travel = (op) => [0, op === "findById" ? LATE : 0];
        const reading = posts.findById("1");
        await jest.advanceTimersByTimeAsync(50);
        await Promise.all([posts.update("1", { title: "mine" }), jest.advanceTimersByTimeAsync(5)]);
        await jest.advanceTimersByTimeAsync(2_000);
        expect((await reading)?.title).toBe("mine");
        expect(server.requests.filter((op) => op === "findById")).toHaveLength(2);
    });

    it("of a save, read before somebody else's change that realtime has brought already", async () => {
        const { posts } = tab();
        let latest: LiveResult<Row> | undefined;
        posts.observe(realtime, (result) => { latest = result; });
        await jest.advanceTimersByTimeAsync(50);
        server.state.travel = (op) => [0, op === "update" ? LATE : 0];
        const save = posts.update("1", { title: "mine" });
        await jest.advanceTimersByTimeAsync(50);
        server.others.put("1", { state: "closed" });
        await jest.advanceTimersByTimeAsync(10_000);
        await save;
        expect(latest?.data).toMatchObject([{ title: "mine", state: "closed" }]);
    });

    it("no longer says that it failed once realtime has delivered the rows", async () => {
        const { posts } = tab();
        await Promise.all([posts.find(), jest.advanceTimersByTimeAsync(5)]);
        server.state.fault = (op) => op === "find" ? new CorabaseApiError("Broken", { status: 500, code: "INTERNAL_ERROR" }) : undefined;
        server.state.frame = () => 100;
        const shown: (string | undefined)[] = [];
        posts.observe(realtime, (result) => { shown.push(result.error?.message); });
        await jest.advanceTimersByTimeAsync(50);
        expect(shown.at(-1)).toBe("Broken");
        await jest.advanceTimersByTimeAsync(200);
        expect(shown.at(-1)).toBeUndefined();
    });

    describe("a read that shows what was undone before realtime could say so", () => {
        const reads = (op = "find") => server.requests.filter((request) => request === op).length;
        const SETTLED = 60_000;
        beforeEach(() => { server.state.gather = 50; });
        const watched = async (posts: ReturnType<typeof tab>["posts"]) => {
            const screen: { list?: Row[]; row?: Row } = {};
            posts.observe(realtime, (result) => { screen.list = result.data; });
            posts.observeById("2", (row) => { screen.row = row; });
            await jest.advanceTimersByTimeAsync(5_000);
            return screen;
        };

        it.each([
            ["the list", () => ({ read: (posts: ReturnType<typeof tab>["posts"]) => posts.find(realtime) })],
            ["another list", () => ({ read: (posts: ReturnType<typeof tab>["posts"]) => posts.find() })],
            ["the row", () => ({ read: (posts: ReturnType<typeof tab>["posts"]) => posts.findById("2") })]
        ])("of %s, does not leave a row that was created and deleted", async (_, how) => {
            const { posts } = tab();
            const screen = await watched(posts);
            server.others.put("2", { title: "short", state: "open" });
            void how().read(posts);
            await jest.advanceTimersByTimeAsync(5);
            server.others.remove("2");
            await jest.advanceTimersByTimeAsync(SETTLED);
            expect(screen.list?.map((row) => row.title)).toEqual(["before"]);
            expect(screen.row).toBeUndefined();
        });

        it("does not leave a value that was changed and changed back", async () => {
            const { posts } = tab();
            server.others.put("2", { title: "second", state: "open" });
            const screen = await watched(posts);
            const held = { ...server.rows.get("2") };
            server.others.put("2", { title: "short" });
            void posts.findById("2");
            await jest.advanceTimersByTimeAsync(5);
            server.rows.set("2", held);
            await jest.advanceTimersByTimeAsync(SETTLED);
            expect(screen.list?.map((row) => row.title)).toEqual(["before", "second"]);
            expect(screen.row?.title).toBe("second");
        });

        it("does not leave it in another tab that took the page from the store", async () => {
            const disconnect = connectTabs();
            try {
                const store = new MemoryOfflineStore();
                const [first, second] = [tab({ store, crossTab: true }), tab({ store, crossTab: true })];
                const screen = await watched(first.posts);
                server.others.put("2", { title: "short", state: "open" });
                void second.posts.find(realtime);
                await jest.advanceTimersByTimeAsync(5);
                server.others.remove("2");
                await jest.advanceTimersByTimeAsync(5);
                // Something of the table is written, which is what the first tab hears of.
                void second.posts.update("1", { title: "mine" });
                await jest.advanceTimersByTimeAsync(SETTLED);
                expect(screen.list?.map((row) => row.title)).toEqual(["mine"]);
                expect(screen.row).toBeUndefined();
            } finally {
                disconnect();
            }
        });

        it("costs no request where realtime follows", async () => {
            const { posts } = tab();
            await watched(posts);
            const before = server.requests.length;
            void posts.update("1", { title: "mine" });
            await jest.advanceTimersByTimeAsync(5_000);
            server.others.put("1", { title: "theirs" });
            void posts.find(realtime);
            await jest.advanceTimersByTimeAsync(5_000);
            void posts.find(realtime);
            void posts.findById("1");
            await jest.advanceTimersByTimeAsync(SETTLED);
            expect(server.requests.slice(before)).toEqual(["update", "find", "find", "findById"]);
        });

        it("is asked for once where reads and realtime never agree", async () => {
            const { posts } = tab();
            server.state.gather = 0;
            await watched(posts);
            // A hook of the read, say: what it adds, no frame has.
            const find = server.client.find;
            server.client.find = async (params) => {
                const result = await find(params);
                return { ...result, data: result.data.map((row) => ({ ...row, title: "as read" })) };
            };
            const before = reads();
            for (let i = 1; i <= 3; i++) {
                void posts.find(realtime);
                await jest.advanceTimersByTimeAsync(SETTLED);
                expect(reads() - before).toBe(i + 1);
            }
            // And where no two reads agree, each is confirmed once and no more.
            let serial = 0;
            server.client.find = async (params) => {
                const result = await find(params);
                return { ...result, data: result.data.map((row) => ({ ...row, title: `read ${++serial}` })) };
            };
            const since = reads();
            void posts.find(realtime);
            void posts.find();
            await jest.advanceTimersByTimeAsync(10 * SETTLED);
            expect(reads() - since).toBeLessThanOrEqual(3);
        });

        it("is not asked for once nobody looks", async () => {
            const { posts } = tab();
            const close = posts.observe(realtime, () => undefined);
            await jest.advanceTimersByTimeAsync(5_000);
            server.others.put("2", { title: "short", state: "open" });
            void posts.find(realtime);
            await jest.advanceTimersByTimeAsync(5);
            server.others.remove("2");
            close();
            const before = server.requests.length;
            await jest.advanceTimersByTimeAsync(SETTLED);
            expect(server.requests).toHaveLength(before);
        });
    });

    // ── At random ──

    /** mulberry32: a small generator, so a seed names one run. */
    const generator = (seed: number) => {
        let state = seed >>> 0;
        return () => {
            state = (state + 0x6D2B79F5) >>> 0;
            let t = state;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    };
    const QUERIES: (FindParams | undefined)[] = [
        undefined,
        { where: { state: ["==", "open"] } },
        { orderBy: ["n", "asc"], limit: 3 },
        { orderBy: ["n", "asc"], limit: 3, offset: 3 },
        { fields: ["id", "n", "v"] }
    ];

    /**
     * Several lists and rows on screen, two tabs at times, changes by others and
     * by the user, a connection that comes and goes. Then the server is well
     * and nothing more happens.
     *
     * What is live shows what the server has. What is not (`realtime: false`)
     * never shows a row as it was before something this tab was told.
     */
    const play = async (seed: number) => {
        const random = generator(seed);
        const below = (n: number) => Math.floor(random() * n);
        const pick = <T>(from: readonly T[]): T => from[below(from.length)];
        jest.spyOn(Math, "random").mockImplementation(random);
        server = lateServer();
        const values = () => ({ n: below(20), state: pick(["open", "closed"]) });
        for (let id = 1; id <= 5; id++) server.others.put(id, values());
        server.state.travel = () => [below(60), pick([0, below(60), below(400)])];
        server.state.frame = () => pick([0, below(60), below(200)]);
        server.state.gather = pick([0, 50]);
        let trouble = 0;
        server.state.fault = () => random() < trouble ? new CorabaseApiError("Busy", { status: 503 }) : undefined;
        const store = new MemoryOfflineStore();
        const watch = (live: boolean) => {
            const { offline, posts } = tab({ store, crossTab: true });
            const screens = new Map<string, { live: boolean; query: FindParams | undefined; id?: Id; shows?: Row[]; error?: Error }>();
            const mount = () => {
                const name = `${screens.size}`;
                const isLive = live && random() < 0.7;
                if (random() < 0.3) {
                    const id = 1 + below(6);
                    screens.set(name, { live: isLive, query: undefined, id });
                    posts.observeById(id, (row) => { screens.get(name)!.shows = row ? [row] : []; }, undefined, { realtime: isLive });
                    return;
                }
                const query = pick(QUERIES);
                screens.set(name, { live: isLive, query });
                posts.observe(query, (result) => { Object.assign(screens.get(name)!, { shows: result.data, error: result.error }); }, undefined, { realtime: isLive });
            };
            mount();
            return { offline, posts, screens, mount };
        };
        const live = random() < 0.7;
        const tabs = Array.from({ length: random() < 0.3 ? 2 : 1 }, () => watch(live));
        for (let step = 0, steps = 5 + below(12); step < steps; step++) {
            const { posts, mount } = pick(tabs);
            const id = 1 + below(7);
            const what = pick(["mount", "read", "read", "row", "save", "save", "saves", "delete", "create", "theirs", "theirs", "theirs", "connection", "trouble"]);
            if (what === "mount") mount();
            else if (what === "read") void posts.find(pick(QUERIES)).catch(() => undefined);
            else if (what === "row") void posts.findById(id).catch(() => undefined);
            else if (what === "save") void posts.update(id, values()).catch(() => undefined);
            else if (what === "saves") void posts.updateMany([{ id: 1, data: values() }, { id: 2, data: values() }]).catch(() => undefined);
            else if (what === "delete") void posts.delete(id).catch(() => undefined);
            else if (what === "create") void posts.create(values()).catch(() => undefined);
            else if (what === "theirs" && live && random() < 0.2) server.others.remove(id);
            else if (what === "theirs" && live) server.others.put(id, values());
            else if (what === "connection") server.state.online = !server.state.online;
            else if (what === "trouble") trouble = pick([0, 0.3]);
            await jest.advanceTimersByTimeAsync(pick([0, below(100), below(500)]));
        }
        server.state.online = true;
        trouble = 0;
        // In steps: what the last timer sets off is not waited for.
        for (let i = 0; i < 12; i++) await jest.advanceTimersByTimeAsync(10_000);
        const wrong: string[] = [];
        tabs.forEach(({ screens, offline }, index) => {
            for (const [name, { live: isLive, query, id, shows, error }] of screens) {
                const truth = id === undefined ? server.page(query).data : [server.rows.get(String(id))].filter((row) => row !== undefined);
                const say = (rows: readonly Row[] | undefined) => rows?.map((row) => `${String(row.id)}v${String(row.v)}`).join(" ");
                const what = `seed ${seed} tab ${index} screen ${name} ${isLive ? "live " : ""}${id === undefined ? JSON.stringify(query) : `row ${id}`}: ${say(shows)} | server ${say(truth)}`;
                if (error && isLive) wrong.push(`${what} error ${error.message}`);
                if (isLive || !live) {
                    const strict = isLive || query?.fields === undefined;
                    // By what was written: the version is the server's, and a
                    // refused write puts back the row as this device had it.
                    const written = (row: Row | undefined) => row && `${String(row.n)} ${String(row.state)}`;
                    const old = (shows ?? []).filter((row) => written(row) !== written(server.rows.get(String(row.id))));
                    if (isLive ? say(shows) !== say(truth) : strict && old.length > 0) wrong.push(what);
                }
            }
            if (offline.api.status().pending > 0) wrong.push(`seed ${seed}: ${offline.api.status().pending} left`);
            offline.dispose();
        });
        jest.clearAllTimers();
        return wrong;
    };

    it("never stays on screen, whatever overtakes what (300 runs)", async () => {
        const held = new Map<string, Promise<unknown>>();
        Object.defineProperty(navigator, "locks", {
            configurable: true,
            value: {
                request: (name: string, run: () => Promise<unknown>) => {
                    const turn = (held.get(name) ?? Promise.resolve()).then(run, run);
                    held.set(name, turn);
                    return turn;
                }
            }
        });
        const disconnect = connectTabs();
        try {
            const wrong = [];
            for (let seed = 1; seed <= 300; seed++) {
                held.clear();
                wrong.push(...await play(seed));
            }
            expect(wrong.slice(0, 20)).toEqual([]);
        } finally {
            disconnect();
            Reflect.deleteProperty(navigator, "locks");
        }
    }, 60_000);
});
