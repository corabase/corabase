/**
 * While anything is queued that may be sent, a request is under way or a retry
 * is scheduled: a write is never left with nothing to send it.
 *
 * Asked from outside, as a user would find out: whatever happened before, the
 * server is well again and the app does nothing more. A few minutes later the
 * queue is empty.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createCorabaseClient } from "../src/index";
import type { OfflineManager } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { busy, connectTabs, offlineWorld, type OfflineWorld } from "./support/offline-world";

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
        await jest.advanceTimersByTimeAsync(4 * MINUTE);
        const left = await store.listQueue(`${user ?? "anon"}|`);
        const shown = tabs.map(({ offline }) => offline.api.status().pending);
        for (const { offline } of tabs) offline.dispose();
        jest.clearAllTimers();
        return { seed, left: left.length, shown: Math.max(...shown), log: log.join(" ") };
    };

    it(`is sent once the server is well, whatever came before (${SEEDS} runs)`, async () => {
        const disconnect = connectTabs();
        try {
            const stranded = [];
            for (let seed = 1; seed <= SEEDS; seed++) {
                const run = await play(seed);
                if (run.left > 0 || run.shown > 0) stranded.push(run);
            }
            expect(stranded.slice(0, 5)).toEqual([]);
        } finally {
            disconnect();
        }
    }, 60_000);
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
