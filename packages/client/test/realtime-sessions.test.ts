/**
 * What the app still listens to, across a change of session.
 *
 * A subscription is opened again under whoever signs in next, whatever became
 * of it before: refused for want of a session, left behind by a sign-out,
 * waiting for a socket that was down. A socket that was gone was not dialled,
 * and a refused subscription was forgotten, so a page that stayed mounted
 * stayed as it was.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createCookieBrowser, flush, json, refusal } from "./support/cookie-browser";
import { MemoryOfflineStore } from "../src/offline-store";
import { setGlobalWebSocket } from "./support/global-websocket";

type Frame = { type: string; requestId?: string; payload?: { token?: string; subscriptionId?: string; channel?: string; state?: unknown } };

/** A server that lets visitors in or not, and refuses some accounts a table; `down`, it takes no socket. */
const server = {
    visitors: false,
    refuses: new Set<string>(),
    down: false
};

class Socket {
    static opened: Socket[] = [];
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    sent: Frame[] = [];
    account: string | undefined;
    live = new Set<string>();

    constructor(public url: string) {
        Socket.opened.push(this);
        setImmediate(() => {
            if (this.readyState === 3) return;
            if (server.down) {
                this.close();
                return;
            }
            this.readyState = 1;
            this.onopen?.();
        });
    }
    send(data: string) {
        const frame: Frame = JSON.parse(data);
        this.sent.push(frame);
        queueMicrotask(() => this.serve(frame));
    }
    private serve({ type, requestId, payload }: Frame) {
        if (type === "AUTHENTICATE") {
            this.account = JSON.parse(Buffer.from(payload!.token!.split(".")[1], "base64url").toString()).uid;
            this.answer({ type: "AUTH_SUCCESS", requestId, payload: {} });
            return;
        }
        const refuse = (code: string) => this.answer({ type: "ERROR", requestId, ...(payload?.channel ? { channel: payload.channel } : { subscriptionId: payload?.subscriptionId }), payload: { error: { code, message: code } } });
        if (type === "unsubscribe") this.live.delete(payload!.subscriptionId!);
        if (type !== "subscribe_collection" && type !== "subscribe_one" && type !== "join_channel") return;
        if (!this.account && !server.visitors) return refuse("UNAUTHORIZED");
        if (this.account && server.refuses.has(this.account)) return refuse("PERMISSION_DENIED");
        if (type === "join_channel") return;
        this.live.add(payload!.subscriptionId!);
        const row = { id: 1, of: this.account ?? "anyone" };
        this.answer(type === "subscribe_one"
            ? { type: "single_update", subscriptionId: payload!.subscriptionId, row }
            : { type: "collection_update", subscriptionId: payload!.subscriptionId, rows: [row], pks: [], meta: { total: 1, limit: 50, offset: 0, hasMore: false } });
    }
    close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.();
    }
    answer(frame: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    of(type: string) { return this.sent.filter((frame) => frame.type === type); }
}

let b: ReturnType<typeof createCookieBrowser>;
const originalWebSocket = globalThis.WebSocket;
const open = () => Socket.opened.filter((socket) => socket.readyState === 1);

beforeEach(() => {
    b = createCookieBrowser();
    Socket.opened = [];
    Object.assign(server, { visitors: false, refuses: new Set(), down: false });
    setGlobalWebSocket(Socket);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
    b.close();
    setGlobalWebSocket(originalWebSocket);
    jest.restoreAllMocks();
});

type Tab = Awaited<ReturnType<typeof b.load>>;
const signIn = async (tab: Tab, name: string) => {
    await tab.auth.signInWithEmail(`${name}@x.test`, "p");
    await flush();
};

describe.each(["listen", "listenById"] as const)("%s, still held", (kind) => {
    const hold = (tab: Tab) => {
        const seen: unknown[] = [];
        const errors: unknown[] = [];
        const onError = (error: Error) => { errors.push("code" in error ? error.code : error.message); };
        const table = tab.data.table("docs");
        const stop = kind === "listen"
            ? table.listen({}, ({ data }) => { seen.push(data[0]?.of); }, onError)
            : table.listenById(1, (row) => { seen.push(row?.of); }, onError);
        return { seen, errors, stop };
    };

    it("refused to a visitor, is opened once they sign in", async () => {
        const tab = await b.load({ realtime: true });
        const { seen, errors } = hold(tab);
        await flush();
        expect(errors).toEqual(["UNAUTHORIZED"]);

        await signIn(tab, "alice");

        expect(seen).toEqual(["alice"]);
        expect(errors).toEqual(["UNAUTHORIZED"]);
        expect(open()).toHaveLength(1);
        expect(open()[0].live.size).toBe(1);
    });

    it("is opened again after a sign-out and a sign-in, with nothing of the first account's", async () => {
        const tab = await b.load({ realtime: true });
        await signIn(tab, "alice");
        const { seen, errors } = hold(tab);
        await flush();
        await tab.auth.signOut();
        await flush();
        // Signing out is no reason to be connected.
        expect(open()).toHaveLength(0);

        await signIn(tab, "bob");

        expect(seen).toEqual(["alice", "bob"]);
        expect(errors).toEqual([]);
        expect(open()).toHaveLength(1);
        expect(open()[0].live.size).toBe(1);
    });

    it("is opened as whoever signs in while the socket is down", async () => {
        const tab = await b.load({ realtime: true });
        server.visitors = true;
        const { seen } = hold(tab);
        await flush();
        server.down = true;
        open()[0].close();
        await flush();
        server.down = false;

        await signIn(tab, "alice");

        expect(seen).toEqual(["anyone", "alice"]);
        expect(open()).toHaveLength(1);
        expect(open()[0].live.size).toBe(1);
    });

    it("refused for its rights, is asked for once more under the next session, and says so once in each", async () => {
        server.refuses.add("alice");
        const tab = await b.load({ realtime: true });
        await signIn(tab, "alice");
        const { seen, errors } = hold(tab);
        await flush();
        // The socket comes back, still alice's.
        open()[0].close();
        await new Promise((resolve) => setTimeout(resolve, 2_100));
        await flush();
        expect(errors).toEqual(["PERMISSION_DENIED"]);

        server.refuses.add("bob");
        await signIn(tab, "bob");
        expect(errors).toEqual(["PERMISSION_DENIED", "PERMISSION_DENIED"]);

        await signIn(tab, "carol");
        expect(seen).toEqual(["carol"]);
        expect(errors).toHaveLength(2);
    });

    it("refused, is not asked for again under the same session, and not at all once let go", async () => {
        const tab = await b.load({ realtime: true });
        const first = hold(tab);
        const second = hold(tab);
        await flush();
        expect(first.errors).toEqual(["UNAUTHORIZED"]);
        expect(second.errors).toEqual(["UNAUTHORIZED"]);
        open()[0].close();
        await new Promise((resolve) => setTimeout(resolve, 2_100));
        await flush();
        expect(open()[0].of(kind === "listen" ? "subscribe_collection" : "subscribe_one")).toEqual([]);

        // One that asks for it now is answered now, and is the only one told.
        const third = hold(tab);
        await flush();
        expect(third.errors).toEqual(["UNAUTHORIZED"]);
        expect(first.errors).toHaveLength(1);

        for (const { stop } of [first, second, third]) stop();
        expect(open()[0].of("unsubscribe")).toEqual([]);
        await signIn(tab, "alice");
        expect(open().flatMap((socket) => [...socket.live])).toEqual([]);
        expect(first.seen).toEqual([]);
    });

    it("refused with an expired session, is opened when the session is refreshed", async () => {
        const tab = await b.load({ realtime: true });
        await signIn(tab, "alice");
        const { seen, errors } = hold(tab);
        await flush();
        expect(seen).toEqual(["alice"]);
        // The server lets go of the session's token, and cannot be asked for another.
        b.browser.online = false;
        const socket = open()[0];
        const id = [...socket.live][0];
        socket.live.clear();
        socket.answer({ type: "ERROR", requestId: id, subscriptionId: id, payload: { error: { code: "UNAUTHORIZED", message: "Token expired" } } });
        await flush();
        expect(errors).toEqual(["UNAUTHORIZED"]);

        b.browser.online = true;
        await tab.auth.refreshSession();
        await flush();

        expect(seen).toEqual(["alice", "alice"]);
        expect(errors).toHaveLength(1);
        expect(open()).toHaveLength(1);
        expect(open()[0].live.size).toBe(1);
    });
});

it.each([true, false])("a visitor's observe(), offline %s, hears of one refusal, and is live once they sign in", async (offline) => {
    // Over HTTP too: a visitor is refused, an account is served its row.
    const fetchFn: typeof fetch = async (input, init) => {
        const path = String(input).split("?")[0];
        if (!path.includes("/data/docs")) return b.fetchFn(input, init);
        const token = new Headers(init?.headers).get("Authorization");
        if (!token) return refusal(401, "UNAUTHORIZED");
        const row = { id: 1, of: "alice" };
        return json(path.endsWith("/1") ? row : { data: [row], meta: { total: 1, limit: 50, offset: 0, hasMore: false } });
    };
    const tab = await b.load({ realtime: true, offline, fetch: fetchFn });
    const errors: unknown[] = [];
    const seen: unknown[] = [];
    const onError = (error: Error) => { errors.push("code" in error ? error.code : error.message); };
    const table = tab.data.table("docs");
    table.observe({}, ({ data }) => { seen.push(data[0]?.of); }, onError);
    table.observeById(1, (row) => { seen.push(row?.of); }, onError);
    await flush();
    expect(errors).toEqual(["UNAUTHORIZED", "UNAUTHORIZED"]);

    await signIn(tab, "alice");
    expect(errors).toHaveLength(2);
    expect(seen.slice(-2)).toEqual(["alice", "alice"]);
    expect(open()[0].live.size).toBe(2);
});

it("the last user's list, kept on screen while the server could not say who is there, is live once it has", async () => {
    const offline = { keepLastUser: true, store: new MemoryOfflineStore() };
    const before = await b.load({ realtime: true, offline });
    await signIn(before, "alice");
    before.close();
    b.browser.online = false;
    const tab = await b.load({ realtime: true, offline });
    const errors: unknown[] = [];
    let shown: unknown[] = [];
    tab.data.table("docs").observe({}, ({ data }) => { shown = data.map((row) => row.of); }, (error) => { errors.push(error.message); });
    await flush();
    b.browser.online = true;
    await tab.auth.refreshSession();
    await flush();

    expect(open()).toHaveLength(1);
    expect(open()[0].account).toBe("alice");
    expect(open()[0].live.size).toBe(1);
    open()[0].answer({ type: "collection_update", subscriptionId: [...open()[0].live][0], rows: [{ id: 1, of: "a change" }], pks: [] });
    await flush();
    expect(shown).toEqual(["a change"]);
});

describe("a channel still joined", () => {
    const tracked = () => open().flatMap((socket) => socket.of("presence_track").map(({ payload }) => payload?.state));
    const reconnect = async () => {
        open()[0].close();
        for (let i = 0; i < 100 && open().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));
        await flush();
    };
    const joined = async (as?: string) => {
        const tab = await b.load({ realtime: true });
        if (as) await signIn(tab, as);
        const channel = tab.realtime.channel("room");
        const rosters: unknown[] = [];
        channel.onPresence((state) => { rosters.push(state); });
        await channel.track({ name: as ?? "a visitor" });
        await flush();
        open()[0].answer({ type: "presence_state", channel: "room", presences: { x: { name: "carl" } } });
        return { tab, channel, rosters };
    };

    it.each([
        ["after a sign-out", async (tab: Tab) => { await tab.auth.signOut(); await flush(); await signIn(tab, "bob"); }],
        ["over the session", (tab: Tab) => signIn(tab, "bob")]
    ])("says nothing of alice once bob signs in %s", async (_how, change) => {
        const { tab, channel, rosters } = await joined("alice");
        await change(tab);

        expect(open()).toHaveLength(1);
        expect(open()[0].account).toBe("bob");
        expect(open()[0].of("join_channel")).toHaveLength(1);
        expect(tracked()).toEqual([]);
        expect(rosters.at(-1)).toEqual({});
        await reconnect();
        expect(tracked()).toEqual([]);

        await channel.track({ name: "bob" });
        await reconnect();
        expect(tracked()).toEqual([{ name: "bob" }]);
        await channel.leave();
    });

    it("says nothing of alice, who was about to be announced as bob signed in", async () => {
        const { tab, channel } = await joined("alice");
        await channel.untrack();
        const late = channel.track({ name: "alice" }).catch(() => undefined);
        await signIn(tab, "bob");
        await late;
        await reconnect();
        expect(tracked()).toEqual([]);
        await channel.leave();
    });

    it.each([
        ["after a sign-out", async (tab: Tab) => { await tab.auth.signOut(); await signIn(tab, "bob"); }],
        ["over the session", (tab: Tab) => signIn(tab, "bob")]
    ])("sends nothing alice asked it to while the socket was down, once bob signs in %s", async (_how, change) => {
        const { tab, channel } = await joined("alice");
        server.down = true;
        open()[0].close();
        await flush();
        const asked = [channel.track({ name: "alice, waiting" }), channel.broadcast("typing", { name: "alice" }).catch(() => undefined)];
        await flush();
        const before = Socket.opened.length;
        server.down = false;
        await change(tab);
        await Promise.all(asked);
        await flush();

        expect(open()[0].account).toBe("bob");
        expect(open()[0].of("join_channel")).toHaveLength(1);
        expect(JSON.stringify(Socket.opened.slice(before).map(({ sent }) => sent))).not.toContain("alice");
        await channel.leave();
    });

    it("announces nobody while signed out", async () => {
        jest.useFakeTimers({ doNotFake: ["setImmediate", "queueMicrotask", "nextTick"] });
        try {
            const { tab, channel } = await joined("alice");
            await tab.auth.signOut();
            await flush();
            const before = Socket.opened.length;
            await jest.advanceTimersByTimeAsync(60_000);
            await flush();
            expect(Socket.opened.slice(before).flatMap((socket) => socket.of("presence_track"))).toEqual([]);
            await channel.leave();
        } finally {
            jest.useRealTimers();
        }
    });

    it.each([
        ["the same user, whose session is refreshed", "alice", (tab: Tab) => tab.auth.refreshSession()],
        ["the same user, who signs in again", "alice", (tab: Tab) => signIn(tab, "alice")],
        ["a visitor who signs in", undefined, (tab: Tab) => signIn(tab, "alice")]
    ])("goes on announcing %s", async (_who, as, change) => {
        server.visitors = true;
        const { tab, channel } = await joined(as);
        await change(tab);
        await flush();
        await reconnect();
        expect(tracked()).toEqual([{ name: as ?? "a visitor" }]);
        await channel.leave();
    });
});

it("signing in opens no socket for an app that listens to nothing", async () => {
    const tab = await b.load({ realtime: true });
    const stop = tab.data.table("docs").listen({}, jest.fn(), jest.fn());
    await flush();
    stop();
    await signIn(tab, "alice");
    await tab.auth.signOut();
    await flush();
    const before = Socket.opened.length;
    await signIn(tab, "bob");
    expect(Socket.opened).toHaveLength(before);
});
