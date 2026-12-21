import { afterEach, beforeEach, expect, it } from "@jest/globals";

import { createMemoryStorage } from "./auth";
import { createCorabaseClient } from "./index";
import { setGlobalWebSocket } from "../test/support/global-websocket";

/** What a sign-out leaves behind on the realtime socket. */

type Frame = { type: string; requestId?: string; payload?: { path?: string; token?: string } };

/** As a browser's: `send` before OPEN throws. */
class StrictSocket {
    static readonly OPEN = 1;
    static all: StrictSocket[] = [];
    readyState = 0;
    sent: Frame[] = [];
    onopen: (() => unknown) | null = null;
    onclose: (() => unknown) | null = null;
    onerror: (() => unknown) | null = null;
    onmessage: ((event: { data: string }) => unknown) | null = null;
    constructor() { StrictSocket.all.push(this); }
    async open(): Promise<void> {
        this.readyState = 1;
        await this.onopen?.();
        await tick();
    }
    close(): void { this.readyState = 3; }
    send(data: string): void {
        if (this.readyState !== 1) throw new Error("InvalidStateError: Still in CONNECTING state.");
        const frame: Frame = JSON.parse(data);
        this.sent.push(frame);
        if (frame.type === "AUTHENTICATE") {
            setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "AUTH_SUCCESS", requestId: frame.requestId, payload: {} }) }), 0);
        }
    }
    get types(): string[] { return this.sent.map(frame => frame.type); }
}

const tick = (ms = 20): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const last = (): StrictSocket => StrictSocket.all[StrictSocket.all.length - 1];

const respond: typeof globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith("/login")) return new Response("{}", { status: 200 });
    const uid: string = JSON.parse(String(init?.body)).email;
    return new Response(JSON.stringify({
        tokens: { accessToken: `tok-${uid}`, refreshToken: `r-${uid}`, accessTokenExpiresAt: Date.now() + 3_600_000 },
        user: { uid, email: uid }
    }), { status: 200 });
};
const makeClient = () => createCorabaseClient({
    baseUrl: "http://h", anonymous: true, fetch: respond, auth: { storage: createMemoryStorage(), autoRefresh: false }
});

let client: ReturnType<typeof makeClient>;
const original = globalThis.WebSocket;
beforeEach(() => {
    StrictSocket.all = [];
    setGlobalWebSocket(StrictSocket);
    client = makeClient();
});
afterEach(() => {
    client.close();
    globalThis.WebSocket = original;
});

it("the first anonymous listen() after a sign-out subscribes", async () => {
    await client.auth.signInWithEmail("a", "p");
    client.table("posts").listen(undefined, () => undefined);
    await last().open();
    expect(last().types).toContain("subscribe_collection");

    await client.auth.signOut();
    const errors: string[] = [];
    client.table("news").listen(undefined, () => undefined, error => errors.push(error.message));
    await tick();
    await last().open();
    expect(errors).toEqual([]);
    expect(last().sent.map(frame => frame.payload?.path)).toContain("news");
});

it("a request in flight at a sign-out is settled then", async () => {
    await client.auth.signInWithEmail("a", "p");
    const outcome = client.ws!.count({ path: "notes" }).then(() => "answered", (error: { code?: string }) => error.code);
    await last().open();
    expect(last().types).toContain("COUNT");
    await client.auth.signOut();
    expect(await Promise.race([outcome, tick(200)])).toBe("CONNECTION_LOST");
});

it.each(["signs out first", "signs in over it"])("a request one account queued is not sent as the next, which %s", async how => {
    await client.auth.signInWithEmail("a", "p");
    const outcome = client.ws!.count({ path: "notes" }).then(() => "answered", (error: { code?: string }) => error.code);
    await tick();
    if (how === "signs out first") await client.auth.signOut();
    await client.auth.signInWithEmail("b", "p");
    client.table("posts").listen(undefined, () => undefined);
    await tick();
    await last().open();
    expect(last().sent.find(frame => frame.type === "AUTHENTICATE")?.payload?.token).toBe("tok-b");
    expect(last().types).toContain("subscribe_collection");
    expect(last().types).not.toContain("COUNT");
    expect(await Promise.race([outcome, tick(200)])).toBe("CONNECTION_LOST");
});

it("a request queued while the page was still finding out who is signed in is sent", async () => {
    client.ws!.count({ path: "notes" }).catch(() => undefined);
    await tick();
    await client.auth.signInWithEmail("a", "p");
    await last().open();
    expect(last().types).toContain("COUNT");
});
