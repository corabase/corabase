import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore } from "../src/offline-store";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";

/**
 * `offline.keepLastUser`: an offline reload in cookie mode opens the last
 * signed-in user's local database instead of the signed-out one.
 *
 * Cookie mode stores nothing about the session on the device, so a load that
 * cannot reach the server has no user. Without the option the user's cache is
 * hidden and their writes queue as the signed-out user's, orphaned at the next
 * sign-in. With it, the last user's data is shown and their writes queue as
 * theirs — and nothing replays until the server confirms the session, because
 * a queue is sent under whoever is signed in, and nobody is yet.
 *
 * A real client against a fake backend: the behaviour lives in the wiring
 * between auth and the offline engine.
 */

const HOUR = 3_600_000;
const LAST_USER_KEY = "rebase-offline:last-user";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function tokenResponse(uid: string): Response {
    return jsonResponse({
        tokens: { accessToken: `token-${uid}`, refreshToken: "", accessTokenExpiresAt: Date.now() + HOUR },
        user: { uid }
    });
}

const refused = () => jsonResponse({ error: { message: "No session", code: "INVALID_TOKEN" } }, 401);
const unreachable = (): Response => { throw new TypeError("Failed to fetch"); };

async function flush() {
    for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
}

function path(input: string | URL | Request): string {
    return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function backend() {
    const state = {
        dataReachable: true,
        /** Off for a server with `requireAuth: false`, where row-level security answers a visitor. */
        requireAuth: true,
        /** What a request without credentials waits for before it is answered. */
        holdVisitor: (): Promise<void> | undefined => undefined,
        refresh: (): Response | Promise<Response> => refused()
    };
    const posts = new Map<string, Record<string, unknown>>();
    const writes: { method: string; authorization: string | null }[] = [];
    let refreshes = 0;
    const fetchStub: typeof fetch = async (input, init) => {
        const url = path(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/auth/refresh")) {
            refreshes++;
            return state.refresh();
        }
        if (url.endsWith("/auth/login")) return tokenResponse("u1");
        if (url.endsWith("/auth/logout")) return jsonResponse({ success: true });
        if (url.includes("/data/posts")) {
            if (!state.dataReachable) throw new TypeError("Failed to fetch");
            const anonymous = !new Headers(init?.headers).get("Authorization");
            if (anonymous) await state.holdVisitor();
            if (method !== "GET") writes.push({ method, authorization: new Headers(init?.headers).get("Authorization") });
            if (anonymous && state.requireAuth) {
                return jsonResponse({ error: { message: "Authentication required", code: "UNAUTHORIZED" } }, 401);
            }
            const byId = /\/data\/posts\/([^/?]+)/.exec(url)?.[1];
            if (method === "GET" && byId !== undefined) {
                const row = anonymous ? undefined : posts.get(byId);
                return row ? jsonResponse(row) : jsonResponse({ error: { message: "Not found", code: "NOT_FOUND" } }, 404);
            }
            if (method === "GET") {
                const data = anonymous ? [] : [...posts.values()];
                return jsonResponse({ data, meta: { total: data.length, limit: 20, offset: 0, hasMore: false } });
            }
            const row = { ...(JSON.parse(String(init?.body)) as Record<string, unknown>) };
            posts.set(String(row.id), row);
            return jsonResponse(row);
        }
        return jsonResponse({});
    };
    return { state, posts, writes, refreshes: () => refreshes, fetchStub };
}

type Backend = ReturnType<typeof backend>;

let open: { close: () => void }[] = [];

function client(server: Backend, store: MemoryOfflineStore, keepLastUser: boolean, syncIntervalMs = 0) {
    const c = createCorabaseClient({
        baseUrl: "http://api.test",
        realtime: false,
        fetch: server.fetchStub,
        offline: { store, syncIntervalMs, crossTab: false, keepLastUser },
        auth: { autoRefresh: false, authFlowMode: "cookie" }
    });
    open.push(c);
    return c;
}

async function queuedTitles(store: MemoryOfflineStore, scope: string): Promise<unknown[]> {
    const queue = await store.listQueue(`${scope}|`);
    return queue.map((m) => (m.data as Record<string, unknown> | undefined)?.title);
}

/** A visit signed in as `uid` that read `posts`, leaving its rows on the device. */
async function earlierVisit(server: Backend, store: MemoryOfflineStore, uid: string, keepLastUser: boolean) {
    server.posts.set("p1", { id: "p1", title: `only ${uid} can see this` });
    server.state.refresh = () => tokenResponse(uid);
    const earlier = client(server, store, keepLastUser);
    await earlier.auth.isInitialized();
    await earlier.data.table("posts").find();
    await flush();
    earlier.close();
}

/** A reload with no connection: the refresh on load cannot reach the server, nor can the data API. */
function offlineReload(server: Backend, store: MemoryOfflineStore, keepLastUser: boolean, syncIntervalMs = 0) {
    server.state.refresh = unreachable;
    server.state.dataReachable = false;
    return client(server, store, keepLastUser, syncIntervalMs);
}

beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
    for (const c of open) c.close();
    open = [];
    jest.restoreAllMocks();
});

describe("offline.keepLastUser", () => {
    it("off (the default): an offline reload is the signed-out user's", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        await earlierVisit(server, store, "u1", false);
        expect(await store.getCache(LAST_USER_KEY)).toBeUndefined();

        const corabase = offlineReload(server, store, false);
        await corabase.auth.isInitialized();
        await corabase.data.table("posts").create({ id: "p2", title: "typed offline" });

        expect(await queuedTitles(store, "anon")).toEqual(["typed offline"]);
        expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
    });

    it("on: an offline reload shows the last user's rows and queues as them", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        await earlierVisit(server, store, "u1", true);

        const corabase = offlineReload(server, store, true);
        await corabase.auth.isInitialized();
        expect(corabase.auth.restoreOutcome()).toBe("unreachable");
        const posts = corabase.data.table("posts");

        expect((await posts.find()).data).toEqual([{ id: "p1", title: "only u1 can see this" }]);
        await posts.create({ id: "p2", title: "typed offline" });

        expect(await queuedTitles(store, "u1")).toEqual(["typed offline"]);
        expect(await queuedTitles(store, "anon")).toEqual([]);
        expect(corabase.auth.getSession()).toBeNull();
        expect(corabase.offline!.status().unverifiedUser).toBe(true);
    });

    it("nothing replays until the session is confirmed, and then it replays as that user", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        await earlierVisit(server, store, "u1", true);
        const corabase = offlineReload(server, store, true);
        await corabase.auth.isInitialized();
        await flush();
        await corabase.data.table("posts").create({ id: "p2", title: "typed offline" });

        // The data API is back, the session is not yet: nothing may go out
        // without the credentials of the user who made it.
        server.state.dataReachable = true;
        expect(await corabase.offline!.sync()).toEqual({ flushed: 0, remaining: 1 });
        expect(server.writes).toEqual([]);

        // The refresh answers once the connection is back, and the client asks
        // again by itself when it sees the connection return.
        server.state.refresh = () => tokenResponse("u1");
        await corabase.data.table("posts").find();
        await flush();

        expect(corabase.auth.getSession()?.user.uid).toBe("u1");
        expect(server.writes.map((w) => w.authorization)).toEqual(["Bearer token-u1"]);
        expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
        expect(await corabase.offline!.pending()).toEqual([]);
    });

    /**
     * Back online, the session not yet confirmed: the refresh has not
     * answered, so every request goes out with no credentials. What comes back
     * is what an anonymous caller may see, not the user's data — and it used
     * to be kept as theirs: an empty list replaced their cached list, and a
     * 404 for one of their rows deleted it from the device. A write was sent
     * without credentials instead of queued for its author.
     */
    describe.each([
        ["a server that wants a session", true],
        ["a server that answers a visitor", false]
    ])("online, before the session is confirmed: %s", (_, requireAuth) => {
        async function unconfirmed(server: Backend, store: MemoryOfflineStore) {
            server.state.requireAuth = requireAuth;
            await earlierVisit(server, store, "u1", true);
            const corabase = offlineReload(server, store, true);
            await corabase.auth.isInitialized();
            await flush();
            // The data API answers again; the refresh still cannot be reached.
            server.state.dataReachable = true;
            await corabase.data.table("posts").find();
            await flush();
            expect(corabase.offline!.status()).toMatchObject({ online: true, unverifiedUser: true });
            return corabase;
        }

        it("answers reads from the last user's rows and keeps the anonymous answer nowhere", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            const corabase = await unconfirmed(server, store);
            const posts = corabase.data.table("posts");
            const mine = [{ id: "p1", title: "only u1 can see this" }];

            expect((await posts.find()).data).toEqual(mine);
            expect(await posts.findById("p1")).toEqual(mine[0]);
            await expect(posts.findById("never read here")).rejects.toMatchObject({ code: "OFFLINE" });
            await expect(posts.count()).rejects.toMatchObject({ code: "OFFLINE" });

            server.state.dataReachable = false;
            expect((await posts.find()).data).toEqual(mine);
            expect(await posts.findById("p1")).toEqual(mine[0]);
        });

        it("queues a write for its author instead of sending it without credentials", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            const corabase = await unconfirmed(server, store);

            await corabase.data.table("posts").create({ id: "p2", title: "typed before the refresh answered" });

            expect(server.writes).toEqual([]);
            expect(await queuedTitles(store, "u1")).toEqual(["typed before the refresh answered"]);

            // Confirmed: it goes out as u1.
            server.state.refresh = () => tokenResponse("u1");
            server.state.dataReachable = false;
            await corabase.data.table("posts").find();
            server.state.dataReachable = true;
            await corabase.data.table("posts").find();
            await flush();
            expect(corabase.auth.getSession()?.user.uid).toBe("u1");
            expect(server.writes.map((w) => w.authorization)).toEqual(["Bearer token-u1"]);
        });
    });

    it("a session the server refuses once reachable signs the device out, and keeps the queue for its author", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        await earlierVisit(server, store, "u1", true);
        const corabase = offlineReload(server, store, true);
        await corabase.auth.isInitialized();
        await flush();
        await corabase.data.table("posts").create({ id: "p2", title: "typed offline" });

        server.state.dataReachable = true;
        server.state.refresh = refused;
        await corabase.data.table("posts").find();
        await flush();

        expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
        expect(await corabase.offline!.pending()).toEqual([]);
        expect(await queuedTitles(store, "u1")).toEqual(["typed offline"]);
        expect(server.writes).toEqual([]);
        expect(await store.getCache(LAST_USER_KEY)).toBeUndefined();
    });

    it("is never used when the server answered that there is no session", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        await earlierVisit(server, store, "u1", true);

        server.state.refresh = refused;
        server.state.dataReachable = false;
        const corabase = client(server, store, true);
        await corabase.auth.isInitialized();
        expect(corabase.auth.restoreOutcome()).toBe("none");
        await corabase.data.table("posts").create({ id: "p2", title: "typed signed out" });

        expect(await queuedTitles(store, "anon")).toEqual(["typed signed out"]);
        expect(await store.getCache(LAST_USER_KEY)).toBeUndefined();
    });

    it("is forgotten at sign-out", async () => {
        const server = backend();
        const store = new MemoryOfflineStore();
        server.state.refresh = () => tokenResponse("u1");
        const corabase = client(server, store, true);
        await corabase.auth.isInitialized();
        await flush();
        expect((await store.getCache(LAST_USER_KEY))?.value).toBe("u1");

        await corabase.auth.signOut();
        await flush();

        expect(await store.getCache(LAST_USER_KEY)).toBeUndefined();
    });

    /** The page loaded while the API was down, and the API comes back. */
    describe("the session is asked about again until the server says", () => {
        const MINUTE = 60_000;
        const settle = () => jest.advanceTimersByTimeAsync(0);

        beforeEach(() => { jest.useFakeTimers(); });
        afterEach(() => {
            for (const c of open) c.close();
            restoreNavigator();
            Reflect.deleteProperty(globalThis, "window");
            jest.useRealTimers();
        });

        const busy = () => jsonResponse({ error: { message: "Busy", code: "UNAVAILABLE" } }, 503);

        async function earlierVisitOf(server: Backend, store: MemoryOfflineStore) {
            server.posts.set("p1", { id: "p1", title: "only u1 can see this" });
            server.state.refresh = () => tokenResponse("u1");
            const earlier = client(server, store, true, MINUTE);
            await settle();
            await earlier.data.table("posts").find();
            await settle();
            earlier.close();
        }

        async function reloaded(server: Backend, store: MemoryOfflineStore, beforeReload = () => {}) {
            await earlierVisitOf(server, store);
            beforeReload();
            const corabase = offlineReload(server, store, true, MINUTE);
            await settle();
            const posts = corabase.data.table("posts");
            const shown: unknown[][] = [];
            posts.observe(undefined, ({ data }) => { shown.push(data.map((row) => row.title)); });
            await posts.create({ id: "p2", title: "typed offline" });
            await settle();
            expect(corabase.offline!.status()).toMatchObject({ pending: 1, unverifiedUser: true });
            return { corabase, posts, shown };
        }
        const back = (server: Backend, uid: string) => {
            server.state.dataReachable = true;
            server.state.refresh = () => tokenResponse(uid);
        };

        it("on a page nobody touches, and what is on screen is then read", async () => {
            const server = backend();
            const { corabase, shown } = await reloaded(server, new MemoryOfflineStore());
            await jest.advanceTimersByTimeAsync(10 * MINUTE);
            back(server, "u1");
            server.posts.set("p1", { id: "p1", title: "changed since" });
            await jest.advanceTimersByTimeAsync(2 * MINUTE);

            expect(corabase.auth.getSession()?.user.uid).toBe("u1");
            expect(corabase.offline!.status()).toMatchObject({ online: true, pending: 0 });
            expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
            expect(server.writes).toEqual([{ method: "POST", authorization: "Bearer token-u1" }]);
            expect(shown.at(-1)).toEqual(["changed since", "typed offline"]);
        });

        it("where the data API answers before the refresh does, reads come from the device meanwhile", async () => {
            const server = backend();
            const { corabase, posts, shown } = await reloaded(server, new MemoryOfflineStore());
            server.state.dataReachable = true;
            server.state.refresh = busy;
            server.posts.set("p1", { id: "p1", title: "changed since" });
            for (let i = 0; i < 20; i++) {
                expect((await posts.find()).data.map((row) => row.title)).toEqual(["only u1 can see this", "typed offline"]);
                await jest.advanceTimersByTimeAsync(5_000);
            }
            expect(server.writes).toEqual([]);

            back(server, "u1");
            await jest.advanceTimersByTimeAsync(2 * MINUTE);
            expect(corabase.offline!.status().pending).toBe(0);
            expect(shown.at(-1)).toEqual(["changed since", "typed offline"]);
        });

        it("where only the refresh failed, what is on screen is read once it is answered", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            await earlierVisitOf(server, store);
            server.state.refresh = busy;
            const corabase = client(server, store, true, MINUTE);
            const shown: unknown[][] = [];
            corabase.data.table("posts").observe(undefined, ({ data }) => { shown.push(data.map((row) => row.title)); });
            await settle();
            server.posts.set("p1", { id: "p1", title: "changed since" });

            // Asked at growing intervals, however many reads are made.
            const before = server.refreshes();
            for (let i = 0; i < 60; i++) {
                expect((await corabase.data.table("posts").find()).data).toEqual([{ id: "p1", title: "only u1 can see this" }]);
                await jest.advanceTimersByTimeAsync(1_000);
            }
            expect(server.refreshes() - before).toBeLessThan(10);
            expect(corabase.offline!.status()).toMatchObject({ online: true, unverifiedUser: true });

            back(server, "u1");
            await jest.advanceTimersByTimeAsync(2 * MINUTE);
            expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
            expect(shown.at(-1)).toEqual(["changed since"]);
        });

        it("where only the refresh failed, a read from before it answered does not make the list a cached one again", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            await earlierVisitOf(server, store);
            server.state.refresh = busy;
            const posts = client(server, store, true, MINUTE).data.table("posts");
            const cached: boolean[] = [];
            posts.observe(undefined, ({ fromCache }) => { cached.push(fromCache); });
            await settle();
            const answers: (() => void)[] = [];
            server.state.holdVisitor = () => new Promise((resolve) => { answers.push(resolve); });
            const early = posts.find();
            await settle();
            expect(answers).toHaveLength(1);

            back(server, "u1");
            await jest.advanceTimersByTimeAsync(2 * MINUTE);
            expect(cached.at(-1)).toBe(false);
            for (const answer of answers) answer();
            await early;
            await settle();
            expect(cached.at(-1)).toBe(false);
        });

        it("where the browser says too early that the connection is back", async () => {
            const page = new EventTarget();
            Object.defineProperty(globalThis, "window", { value: page, configurable: true });
            const server = backend();
            const { corabase } = await reloaded(server, new MemoryOfflineStore(), () => setNavigatorOnLine(false));
            setNavigatorOnLine(true);
            page.dispatchEvent(new Event("online"));
            await jest.advanceTimersByTimeAsync(1_500);
            back(server, "u1");
            await jest.advanceTimersByTimeAsync(2 * MINUTE);

            expect(corabase.offline!.status().pending).toBe(0);
            expect(server.writes).toEqual([{ method: "POST", authorization: "Bearer token-u1" }]);
        });

        it("and when it is somebody else's, neither rows nor writes of the last user go over to them", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            const { corabase, shown } = await reloaded(server, store);
            server.posts.clear();
            server.posts.set("p9", { id: "p9", title: "u2's" });
            back(server, "u2");
            await jest.advanceTimersByTimeAsync(2 * MINUTE);

            expect(corabase.auth.getSession()?.user.uid).toBe("u2");
            expect(server.writes).toEqual([]);
            expect(await queuedTitles(store, "u1")).toEqual(["typed offline"]);
            expect(shown.at(-1)).toEqual(["u2's"]);
        });

        it("and when there is none, the device is signed out and stops asking", async () => {
            const server = backend();
            const store = new MemoryOfflineStore();
            const { corabase, shown } = await reloaded(server, store);
            server.state.dataReachable = true;
            server.state.refresh = refused;
            await jest.advanceTimersByTimeAsync(2 * MINUTE);

            expect(corabase.offline!.status().unverifiedUser).toBeUndefined();
            expect(server.writes).toEqual([]);
            expect(await queuedTitles(store, "u1")).toEqual(["typed offline"]);
            expect(shown.at(-1)).toEqual([]);
            const asked = server.refreshes();
            await jest.advanceTimersByTimeAsync(10 * MINUTE);
            expect(server.refreshes()).toBe(asked);
        });

        it("sync() asks as well, and sends what was queued once it is answered", async () => {
            const server = backend();
            const { corabase } = await reloaded(server, new MemoryOfflineStore());
            back(server, "u1");
            expect(await corabase.offline!.sync()).toEqual({ flushed: 1, remaining: 0 });
        });

        it("a refresh that never answers holds up a sign-in for five seconds, not longer", async () => {
            const server = backend();
            const { corabase } = await reloaded(server, new MemoryOfflineStore());
            const never = new Promise<Response>(() => undefined);
            server.state.refresh = () => never;
            await jest.advanceTimersByTimeAsync(MINUTE);
            server.state.dataReachable = true;
            let signedIn = false;
            void corabase.auth.signInWithEmail("u1@x.test", "pw").then(() => { signedIn = true; });
            await jest.advanceTimersByTimeAsync(5100);
            expect(signedIn).toBe(true);
            await jest.advanceTimersByTimeAsync(MINUTE);
            expect(corabase.offline!.status().pending).toBe(0);
        });
    });
});
