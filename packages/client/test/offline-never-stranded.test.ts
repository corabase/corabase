/**
 * While anything is queued that may be sent, or a list on screen waits for a
 * good read, a request is under way or a retry is scheduled: neither is left
 * with nothing to ask for it.
 *
 * Asked from outside, as a user would find out: whatever happened before, the
 * server is well again and the app does nothing more. A few minutes later the
 * queue is empty and the list is the server's.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { createCorabaseClient } from "../src/index";
import type { LiveResult, OfflineManager } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { busy, connectTabs, offlineWorld, refused, type OfflineWorld } from "./support/offline-world";

const MINUTE = 60_000;
const SEEDS = 400;

/** mulberry32: a small generator, so a seed names one run. */
function generator(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

describe("a queued write", () => {
    let world: OfflineWorld;
    let open: OfflineManager[];

    beforeEach(() => {
        jest.useFakeTimers();
        world = offlineWorld();
        open = [];
    });
    afterEach(() => {
        for (const offline of open) offline.dispose();
        restoreNavigator();
        jest.restoreAllMocks();
        jest.useRealTimers();
    });
    const tab = (config = {}) => {
        const opened = world.tab(config);
        open.push(opened.offline);
        return { offline: opened.offline, store: opened.store, posts: opened.table("posts") };
    };
    const loseOneRequest = async (posts: ReturnType<typeof tab>["posts"]) => {
        world.state.online = false;
        await posts.find().catch(() => undefined);
        world.state.online = true;
    };

    it("is sent when sync() was called, with nothing queued yet, just after a request failed", async () => {
        const { offline, posts } = tab();
        await posts.find();
        await loseOneRequest(posts);
        await offline.api.sync();
        await posts.create({ title: "new" }, "1");
        await jest.advanceTimersByTimeAsync(3 * MINUTE);
        expect(offline.api.status()).toMatchObject({ pending: 0, online: true });
        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
    });

    it("is sent when somebody else signed in just after a request failed", async () => {
        const { offline, posts } = tab();
        offline.setScope("ann");
        await posts.find();
        await loseOneRequest(posts);
        offline.setScope("bob");
        await jest.advanceTimersByTimeAsync(0);
        await posts.create({ title: "new" }, "1");
        await jest.advanceTimersByTimeAsync(3 * MINUTE);
        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
    });

    it("is sent when its user was signed in anew while a replay was running", async () => {
        const { offline, posts } = tab();
        offline.setScope("ann");
        await posts.find();
        world.state.online = false;
        await posts.create({ title: "first" }, "1");
        world.state.online = true;
        world.state.gate = () => new Promise((resolve) => setTimeout(resolve, 100));
        void offline.api.sync();
        await jest.advanceTimersByTimeAsync(10);
        await posts.create({ title: "second" }, "2");
        // A session that is restored again, say.
        offline.holdScope();
        offline.setScope("ann");
        await jest.advanceTimersByTimeAsync(3 * MINUTE);
        expect([...world.rows("posts").keys()].sort()).toEqual(["1", "2"]);
    });

    it("is sent when it joined the queue as the user's data was cleared", async () => {
        const { offline, posts } = tab();
        await posts.find();
        await loseOneRequest(posts);
        await offline.api.sync();
        const write = posts.create({ title: "new" }, "1");
        await offline.api.clear();
        await write;
        await jest.advanceTimersByTimeAsync(3 * MINUTE);
        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
    });

    it("is sent where the browser says there is no network and no event says that there is one again", async () => {
        // A worker: `navigator.onLine`, and no `window` to hear `online` on.
        const { offline, posts } = tab();
        await posts.find();
        setNavigatorOnLine(false);
        await posts.create({ title: "new" }, "1");
        setNavigatorOnLine(true);
        await jest.advanceTimersByTimeAsync(3 * MINUTE);
        expect(offline.api.status().pending).toBe(0);
        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
    });

    const play = async (seed: number) => {
        const random = generator(seed);
        const below = (n: number) => Math.floor(random() * n);
        const pick = <T>(from: readonly T[]): T => from[below(from.length)];
        jest.spyOn(Math, "random").mockImplementation(random);
        world = offlineWorld();
        const slowly = () => random() < 0.5 ? undefined : new Promise<void>((resolve) => setTimeout(resolve, below(60)));
        world.state.gate = slowly;
        world.state.answerGate = slowly;
        let trouble = 0;
        world.state.fault = () => random() < trouble ? pick([busy(429), busy(503), "lost" as const]) : undefined;
        const store = new MemoryOfflineStore();
        const tabs = Array.from({ length: random() < 0.3 ? 2 : 1 }, () => tab({ store, crossTab: true }));
        let user: string | undefined = "ann";
        for (const { offline } of tabs) offline.setScope(user);
        const log: string[] = [];
        // Some have the list on screen, which has to be right in the end too.
        const screens = tabs.filter(() => random() < 0.5).map(({ offline, posts }) => {
            const screen: { result?: LiveResult<Row>; offline: OfflineManager } = { offline };
            posts.observe(undefined, (result) => { screen.result = result; }, () => undefined);
            return screen;
        });
        for (let step = 0, steps = 3 + below(10); step < steps; step++) {
            const { offline, posts } = pick(tabs);
            const what = pick(["connection", "connection", "trouble", "read", "read", "write", "write", "write", "sync", "sync", "user", "again", "clear", "time"]);
            log.push(what);
            if (what === "connection") world.state.online = !world.state.online;
            else if (what === "trouble") trouble = pick([0, 0.5]);
            else if (what === "read") void posts.find().catch(() => undefined);
            else if (what === "write") void posts.upsert({ id: pick(["1", "2"]), step }).catch(() => undefined);
            else if (what === "sync") void offline.api.sync().catch(() => undefined);
            else if (what === "user") {
                user = pick(["ann", "bob", undefined]);
                for (const each of tabs) each.offline.setScope(user);
            } else if (what === "again") {
                for (const each of tabs) {
                    each.offline.holdScope();
                    each.offline.setScope(user);
                }
            } else if (what === "clear") void offline.api.clear();
            else await jest.advanceTimersByTimeAsync(below(3_000));
            await jest.advanceTimersByTimeAsync(random() < 0.5 ? 0 : below(80));
        }
        world.state.online = true;
        trouble = 0;
        for (let i = 0; i < 8; i++) await jest.advanceTimersByTimeAsync(MINUTE / 2);
        const left = await store.listQueue(`${user ?? "anon"}|`);
        const truth = [...world.rows("posts").values()].map((row) => JSON.stringify(row)).sort();
        // Cleared, a list stays empty until it is asked for again.
        const wrong = log.includes("clear") ? 0 : screens.filter(({ result, offline }) => !result || result.fromCache || result.error !== undefined || !offline.api.status().online
            // What another tab or another user wrote is no news to it, without realtime.
            || (tabs.length === 1 && !log.includes("user") && JSON.stringify(result.data.map((row) => JSON.stringify(row)).sort()) !== JSON.stringify(truth))).length;
        const shown = tabs.map(({ offline }) => offline.api.status().pending);
        for (const { offline } of tabs) offline.dispose();
        jest.clearAllTimers();
        return { seed, left: left.length, shown: Math.max(...shown), wrong, log: log.join(" ") };
    };

    it(`is sent once the server is well, and a list on screen read, whatever came before (${SEEDS} runs)`, async () => {
        const disconnect = connectTabs();
        try {
            const stranded = [];
            for (let seed = 1; seed <= SEEDS; seed++) {
                const run = await play(seed);
                if (run.left > 0 || run.shown > 0 || run.wrong > 0) stranded.push(run);
            }
            expect(stranded.slice(0, 5)).toEqual([]);
        } finally {
            disconnect();
        }
    }, 60_000);
});

describe("a list on screen whose last read failed, with nothing queued", () => {
    let world: OfflineWorld;
    let open: OfflineManager[];
    let requests: () => number;

    beforeEach(() => {
        jest.useFakeTimers();
        world = offlineWorld();
        world.rows("posts").set("1", { id: "1", title: "there" });
        world.rows("tags").set("1", { id: "1", title: "a tag" });
        open = [];
        requests = () => world.requests.length;
    });
    afterEach(() => {
        for (const offline of open) offline.dispose();
        restoreNavigator();
        jest.restoreAllMocks();
        jest.useRealTimers();
    });
    const tab = (config = {}) => {
        const opened = world.tab(config);
        open.push(opened.offline);
        return opened;
    };
    /** In steps: what a timer sets off is not waited for. */
    const pass = async (ms: number) => { for (let i = 0; i < ms / 500; i++) await jest.advanceTimersByTimeAsync(500); };
    type Screen = { result?: LiveResult<Row>; error?: unknown };
    const watch = (opened: ReturnType<typeof tab>, table = "posts") => {
        const screen: Screen = {};
        const stop = opened.table(table).observe(undefined, (result) => { screen.result = result; }, (error) => { screen.error = error; });
        return { screen, stop };
    };
    const good = (title: string) => ({ data: [{ id: "1", title }], fromCache: false });

    it.each([
        ["was too busy", () => { world.state.fault = () => busy(503); }, () => { world.state.fault = undefined; }],
        ["was not reached", () => { world.state.online = false; }, () => { world.state.online = true; }]
    ])("is read again once the server, which %s, is well", async (_, trouble, well) => {
        const opened = tab();
        trouble();
        const { screen } = watch(opened);
        let row: unknown;
        opened.table("posts").observeById("1", (value) => { row = value; });
        await pass(5 * MINUTE);
        expect(screen.error).toBeDefined();
        // A minute apart by now.
        const before = requests();
        await pass(5 * MINUTE);
        expect(requests() - before).toBeLessThanOrEqual(14);
        well();
        await pass(2 * MINUTE);
        expect(screen.result).toMatchObject(good("there"));
        expect(row).toMatchObject({ title: "there" });
        expect(opened.offline.api.status().online).toBe(true);
        const settled = requests();
        await pass(10 * MINUTE);
        expect(requests()).toBe(settled);
    });

    it("is read again as soon after an outage among a dozen lists as on its own", async () => {
        const back = async (lists: number) => {
            const id = `new-${lists}`;
            const opened = tab();
            const { screen } = watch(opened);
            for (let i = 1; i < lists; i++) opened.table("posts").observe({ limit: 50 + i }, () => undefined);
            await pass(1_000);
            world.state.online = false;
            world.state.gate = () => new Promise((resolve) => setTimeout(resolve, 10));
            void Promise.all(Array.from({ length: lists }, (_, i) => opened.table("posts").find({ limit: 50 + i }).catch(() => undefined)));
            await opened.table("tags").create({ title: "new" }, id);
            await pass(3_000);
            world.state.online = true;
            const from = Date.now();
            while (!world.rows("tags").has(id) && Date.now() - from < 2 * MINUTE) await pass(100);
            expect(screen.result).toBeDefined();
            opened.offline.dispose();
            return Date.now() - from;
        };
        // The waits are spread at random: the same spread for both, or the two are not comparable.
        jest.spyOn(Math, "random").mockReturnValue(0.5);
        const alone = await back(1);
        expect(alone).toBeLessThan(5_000);
        expect(await back(12)).toBe(alone);
    });

    it("is read again after another request found the server gone", async () => {
        const opened = tab();
        const { screen } = watch(opened);
        await pass(1_000);
        world.state.online = false;
        await opened.table("tags").find().catch(() => undefined);
        world.rows("posts").set("1", { id: "1", title: "changed" });
        world.state.online = true;
        await pass(2 * MINUTE);
        expect(screen.result).toMatchObject(good("changed"));
        expect(opened.offline.api.status().online).toBe(true);
    });

    it("is read again where the browser says there is no network and no event says that there is one again", async () => {
        const opened = tab();
        setNavigatorOnLine(false);
        const { screen } = watch(opened);
        await pass(MINUTE);
        expect(requests()).toBe(0);
        setNavigatorOnLine(true);
        await pass(2 * MINUTE);
        expect(screen.result).toMatchObject(good("there"));
    });

    it.each([undefined, 30])("is read again without sending a queued write before its wait is over (Retry-After: %s)", async (retryAfterSeconds) => {
        const opened = tab();
        watch(opened);
        await pass(1_000);
        world.state.online = false;
        await opened.table("tags").create({ title: "new" }, "2");
        world.state.online = true;
        const sent: number[] = [];
        world.state.fault = ({ op }) => {
            if (op !== "create") return undefined;
            sent.push(Date.now());
            return new CorabaseApiError("Slow down", { status: 429, retryAfterSeconds });
        };
        await pass(2 * MINUTE);
        expect(opened.offline.api.status().online).toBe(true);
        expect(sent.length).toBeGreaterThan(2);
        const waits = sent.slice(1).map((at, i) => at - sent[i]);
        // 1 s, doubling to a minute, and up to a fifth either way; or as long as it was asked to wait.
        waits.forEach((wait, i) => expect(wait).toBeGreaterThanOrEqual(retryAfterSeconds ? 30_000 : 0.8 * Math.min(MINUTE, 1_000 * 2 ** (i + 1))));
    });

    it("is read again though a write to another table waits for a server that has no time for it", async () => {
        const opened = tab();
        world.state.online = false;
        void opened.table("tags").create({ title: "new" }, "2");
        await pass(1_000);
        world.state.online = true;
        world.state.fault = ({ table }) => table === "tags" ? busy(503) : undefined;
        await pass(MINUTE);
        expect(opened.offline.api.status().pending).toBe(1);
        world.state.fault = () => busy(503);
        const { screen } = watch(opened);
        await pass(1_000);
        world.state.fault = ({ table }) => table === "tags" ? busy(503) : undefined;
        await pass(4 * MINUTE);
        expect(opened.offline.api.status().pending).toBe(1);
        expect(screen.result).toMatchObject(good("there"));
    });

    it("is not read again once nobody looks, nor when it was refused for good, nor with retries off", async () => {
        world.state.fault = () => busy(503);
        const { stop } = watch(tab());
        await pass(3_000);
        stop();
        const before = requests();
        await pass(10 * MINUTE);
        expect(requests()).toBe(before);

        world.state.fault = () => refused();
        const second = watch(tab());
        await pass(10 * MINUTE);
        expect(second.screen.error).toBeDefined();
        expect(requests()).toBe(before + 1);

        world.state.fault = () => busy(503);
        watch(tab({ syncIntervalMs: 0 }));
        await pass(10 * MINUTE);
        expect(requests()).toBe(before + 2);
    });

    it("is waited for with one timer, however many lists there are", async () => {
        const opened = tab();
        world.state.fault = () => busy(503);
        const names = Array.from({ length: 20 }, (_, i) => `table${i}`);
        for (const name of names) watch(opened, name);
        await pass(1_000);
        expect(jest.getTimerCount()).toBeLessThanOrEqual(1);
        const before = requests();
        await pass(10 * MINUTE);
        // Each of them every minute, once the wait has grown to that.
        expect((requests() - before) / names.length).toBeLessThanOrEqual(16);
    });
});

describe("a sign-in just after a request failed", () => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

    it("is contact with the server: what is on screen is read at once, and the client is online", async () => {
        let up = true;
        const reads: (string | null)[] = [];
        const client = createCorabaseClient({
            baseUrl: "http://api.test",
            realtime: false,
            auth: { autoRefresh: false, persistSession: false },
            offline: { store: new MemoryOfflineStore(), crossTab: false },
            fetch: async (input, init) => {
                if (!up) throw new TypeError("Failed to fetch");
                if (String(input).endsWith("/auth/login")) {
                    return answer({
                        tokens: { accessToken: "token-bob", refreshToken: "r", accessTokenExpiresAt: Date.now() + 3_600_000 },
                        user: { uid: "bob" }
                    });
                }
                const as = new Headers(init?.headers).get("Authorization");
                reads.push(as);
                return answer({ data: as ? [{ id: "1", title: "bob's" }] : [], meta: { total: 0, limit: 20, offset: 0, hasMore: false } });
            }
        });
        try {
            const shown: unknown[] = [];
            client.data.table("posts").observe(undefined, ({ data }) => { shown.push(data); });
            for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
            up = false;
            await client.data.table("posts").find();
            up = true;
            expect(client.offline!.status().online).toBe(false);

            await client.auth.signInWithEmail("bob@x.test", "pw");
            for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));

            expect(client.offline!.status().online).toBe(true);
            expect(reads.at(-1)).toBe("Bearer token-bob");
            expect(shown.at(-1)).toEqual([{ id: "1", title: "bob's" }]);
        } finally {
            client.close();
        }
    });
});
