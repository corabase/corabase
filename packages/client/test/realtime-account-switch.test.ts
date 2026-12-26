import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createCookieBrowser, flush } from "./support/cookie-browser";
import { setGlobalWebSocket } from "./support/global-websocket";

/**
 * The realtime socket of a tab whose refresh finds another account signed in:
 * the browser's cookie is another tab's to change (see
 * `auth-cookie-account-switch.test.ts`).
 */

type Frame = { type: string; requestId?: string; payload?: { token?: string; subscriptionId?: string } };

/** Lets in every token of a live session, and answers nothing else until told. */
class Socket {
    static opened: Socket[] = [];
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    sent: Frame[] = [];

    constructor(public url: string) {
        Socket.opened.push(this);
        setImmediate(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(data: string) {
        const frame: Frame = JSON.parse(data);
        this.sent.push(frame);
        if (frame.type === "AUTHENTICATE") queueMicrotask(() => this.answer({ type: "AUTH_SUCCESS", requestId: frame.requestId, payload: {} }));
    }
    close() { this.readyState = 3; this.onclose?.(); }
    answer(frame: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(frame) }); }
    of(type: string) { return this.sent.filter((frame) => frame.type === type); }
    /** Whose tokens this socket was shown. */
    accounts() {
        return this.of("AUTHENTICATE").map((f): unknown =>
            JSON.parse(Buffer.from(f.payload!.token!.split(".")[1], "base64url").toString()).uid);
    }
}

let b: ReturnType<typeof createCookieBrowser>;
const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
    b = createCookieBrowser();
    Socket.opened = [];
    setGlobalWebSocket(Socket);
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
    b.close();
    setGlobalWebSocket(originalWebSocket);
    jest.restoreAllMocks();
});

async function aliceThenBobElsewhere(open: (tab: Awaited<ReturnType<typeof b.load>>) => void) {
    const tab = await b.load({ realtime: true });
    await tab.auth.signInWithEmail("alice@x.test", "p");
    open(tab);
    await flush();
    const other = await b.load();
    await other.auth.signOut();
    await other.auth.signInWithEmail("bob@x.test", "p");
    return { tab, alices: Socket.opened[0] };
}

it("re-sends a refused live query as the new account, without failing it", async () => {
    const onError = jest.fn();
    const { alices } = await aliceThenBobElsewhere((tab) => { tab.data.table("inbox").listen({}, jest.fn(), onError); });
    const subscribe = alices.of("subscribe_collection")[0];

    alices.answer({ type: "ERROR", requestId: subscribe.requestId, subscriptionId: subscribe.payload!.subscriptionId, payload: { error: { code: "UNAUTHORIZED", message: "Session revoked" } } });
    await flush();

    expect(Socket.opened).toHaveLength(2);
    expect(Socket.opened[1].accounts()).toEqual(["bob"]);
    expect(Socket.opened[1].of("subscribe_collection")).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
});

it("does not send a request that was waiting to authenticate as the new account", async () => {
    const { tab, alices } = await aliceThenBobElsewhere((tab) => { tab.data.table("inbox").listen({}, jest.fn()); });
    const refused = tab.ws!.executeSql("select 1").catch((e: unknown) => e);
    await flush();
    const now = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(now + 61 * 60_000);

    const sql = alices.of("EXECUTE_SQL")[0];
    alices.answer({ type: "ERROR", requestId: sql.requestId, payload: { error: { code: "UNAUTHORIZED", message: "Session revoked" } } });
    const waiting = tab.ws!.executeSql("delete from notes").catch((e: unknown) => e);
    await flush();

    expect(await refused).toMatchObject({ code: "UNAUTHORIZED" });
    expect(Socket.opened[1].accounts()).toContain("bob");
    expect(Socket.opened[1].of("EXECUTE_SQL")).toEqual([]);
    expect(await waiting).toMatchObject({ code: "CONNECTION_LOST" });
});
