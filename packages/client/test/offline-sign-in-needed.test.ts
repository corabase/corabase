import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { createMemoryStorage } from "../src/auth";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore } from "../src/offline-store";
import { offlineWorld } from "./support/offline-world";

/** A 401 says who may write, and nothing about what was written. */
const signIn = () => new CorabaseApiError("Sign in to do that", { status: 401, code: "UNAUTHORIZED" });

describe("a queued write answered 401", () => {
    beforeEach(() => {
        jest.useFakeTimers({ now: 1_800_000_000_000 });
        // What the browser says "online" on.
        Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
    });
    afterEach(() => {
        Reflect.deleteProperty(globalThis, "window");
        jest.useRealTimers();
    });
    const HOUR = 60 * 60_000;

    async function queued(scope: string | undefined, tables = ["posts"], config = {}) {
        const world = offlineWorld();
        const store = new MemoryOfflineStore();
        const told: Error[] = [];
        const open = () => {
            const tab = world.tab({ store, onSyncError: (error) => told.push(error), ...config });
            if (scope) tab.offline.setScope(scope);
            return tab;
        };
        const tab = open();
        world.state.online = false;
        for (const name of tables) await tab.table(name).create({ title: name });
        world.requests.length = 0;
        world.state.online = true;
        let closed = new Set(["posts"]);
        world.state.fault = ({ op, table }) => !op.startsWith("find") && closed.has(table) ? signIn() : undefined;
        return { world, told, open, tab, letIn: () => { closed = new Set(); } };
    }

    it.each([["an account", "ann"], ["nobody", undefined]])("made by %s: is kept with the reason, and not sent again by itself", async (_name, scope) => {
        const { world, told, tab } = await queued(scope);
        await tab.offline.sync();
        await jest.advanceTimersByTimeAsync(24 * HOUR);
        window.dispatchEvent(new Event("online"));
        await jest.advanceTimersByTimeAsync(HOUR);
        expect(world.requests).toHaveLength(1);
        expect(told).toEqual([]);
        expect(await tab.offline.api.pending()).toEqual([expect.objectContaining({ lastError: "Sign in to do that" })]);
        expect(tab.offline.api.status()).toMatchObject({ pending: 1, lastError: "Sign in to do that", online: true });
        tab.offline.dispose();
    });

    it("goes once its author signs in, however many times it was asked for", async () => {
        const { world, told, open, tab, letIn } = await queued("ann");
        for (let i = 0; i < 12; i++) await tab.offline.api.sync();
        tab.offline.dispose();
        const later = open();
        await later.offline.sync();
        expect(await later.offline.api.pending()).toHaveLength(1);
        letIn();
        later.offline.credentialsChanged();
        await jest.advanceTimersByTimeAsync(10);
        expect(world.rows("posts").size).toBe(1);
        expect(told).toEqual([]);
        later.offline.dispose();
    });

    it("made by an account: nothing else of theirs is tried", async () => {
        const { world, tab } = await queued("ann", ["posts", "notes"]);
        await tab.offline.sync();
        expect(world.requests).toHaveLength(1);
        tab.offline.dispose();
    });

    it("made signed out: is not sent as whoever signs in, and goes when it is accepted signed out", async () => {
        const { world, told, tab, letIn } = await queued(undefined);
        await tab.offline.sync();
        letIn();
        tab.offline.setScope("ann");
        await jest.advanceTimersByTimeAsync(HOUR);
        expect(world.rows("posts").size).toBe(0);
        expect(await tab.offline.api.pending({ orphaned: true })).toHaveLength(1);
        tab.offline.setScope(undefined);
        await jest.advanceTimersByTimeAsync(10);
        expect(world.rows("posts").size).toBe(1);
        expect(told).toEqual([]);
        tab.offline.dispose();
    });

    it("made signed out: does not hold up a table that takes writes from anybody", async () => {
        const { world, tab } = await queued(undefined, ["posts", "posts", "feedback"]);
        await tab.offline.sync();
        expect(world.rows("feedback").size).toBe(1);
        expect(world.requests.map((request) => request.table)).toEqual(["posts", "feedback"]);
        expect(await tab.offline.api.pending()).toHaveLength(2);
        tab.offline.dispose();
    });

    it("in a batch, keeps the batch", async () => {
        const { world, told, tab, letIn } = await queued(undefined, [], { replayBatchSize: 10 });
        const { onLine } = navigator;
        Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
        for (const title of ["a", "b"]) await tab.table("posts").create({ title });
        Object.defineProperty(navigator, "onLine", { value: onLine, configurable: true });
        await tab.offline.sync();
        expect(world.requests).toHaveLength(1);
        letIn();
        await tab.offline.api.sync();
        expect(world.writes()).toHaveLength(2);
        expect(world.rows("posts").size).toBe(2);
        expect(told).toEqual([]);
        tab.offline.dispose();
    });
});

describe("a client whose queued write was answered 401", () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

    function open(token?: string) {
        const state = { down: false, accepts: "none", refresh: 200, writes: [] as (string | null)[], answer: Promise.resolve() };
        let issued = 0;
        const told: Error[] = [];
        const client = createCorabaseClient({
            baseUrl: "http://api.test", realtime: false, anonymous: true, ...(token ? { token } : {}),
            auth: { storage: createMemoryStorage(), autoRefresh: false },
            offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0, onSyncError: (error) => told.push(error) },
            fetch: async (input, init) => {
                if (state.down) throw new TypeError("Failed to fetch");
                const url = String(input);
                const session = () => json({
                    tokens: { accessToken: `t${++issued}`, refreshToken: "r", accessTokenExpiresAt: Date.now() + 3_600_000 }, user: { uid: "ann" }
                });
                if (url.endsWith("/login")) return session();
                if (url.endsWith("/refresh")) return state.refresh === 200 ? session() : json({ error: { message: "slow", code: "RATE_LIMITED" } }, state.refresh);
                if (init?.method !== "POST") return json({ data: [], meta: { total: 0, hasMore: false } });
                const sentAs = new Headers(init.headers).get("Authorization");
                state.writes.push(sentAs);
                await state.answer;
                return sentAs === `Bearer ${state.accepts}`
                    ? json({ id: "1", title: "typed" }, 201)
                    : json({ error: { message: "Sign in", code: "UNAUTHORIZED" } }, 401);
            }
        });
        const type = async () => {
            state.down = true;
            await client.table("posts").create({ title: "typed" });
            state.down = false;
        };
        return { client, state, told, type, offline: client.offline! };
    }

    it("sends it when the same person signs in again", async () => {
        const { client, state, told, type, offline } = open();
        await client.auth.signInWithEmail("ann", "p");
        await settle();
        await type();
        await offline.sync();
        // Refused, and refused again with a renewed token.
        expect(state.writes).toEqual(["Bearer t1", "Bearer t2"]);
        expect(await offline.pending()).toHaveLength(1);
        state.accepts = "t3";
        await client.auth.signInWithEmail("ann", "p");
        await settle();
        expect(state.writes.at(-1)).toBe("Bearer t3");
        expect(await offline.pending()).toEqual([]);
        expect(told).toEqual([]);
        client.close();
    });

    it("does not send it as somebody who signs in while it is on its way", async () => {
        const { client, state, told, type, offline } = open();
        await type();
        let answer = () => {};
        state.answer = new Promise<void>((resolve) => { answer = resolve; });
        const syncing = offline.sync();
        await settle();
        expect(state.writes).toEqual([null]);
        state.accepts = "t2";
        await client.auth.signInWithEmail("ann", "p");
        answer();
        await syncing;
        await settle();
        expect(state.writes).toEqual([null]);
        expect(await offline.pending({ orphaned: true })).toHaveLength(1);
        expect(told).toEqual([]);
        client.close();
    });

    it("sends it when the app sets another token", async () => {
        const { client, state, type, offline } = open("old");
        await type();
        await offline.sync();
        expect(await offline.pending()).toHaveLength(1);
        state.accepts = "new";
        client.setToken("new");
        await settle();
        expect(await offline.pending()).toEqual([]);
        client.close();
    });
});
