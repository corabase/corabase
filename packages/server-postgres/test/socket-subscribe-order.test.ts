/**
 * What a socket says about one subscription takes effect in the order it said it.
 *
 * Past the socket's own allowance a subscribe asks the caller's data rate
 * limiter, which may answer from a shared store, and an unsubscribe asks
 * nobody. Sent right after it — a view opened and left — the unsubscribe
 * went first, found nothing to end, and the subscription was then opened for
 * good: read again on every write, for a page that was no longer there. Two
 * subscribes under one id could change places the same way.
 */
import http from "http";
import WebSocket from "ws";
import { col, defineTable } from "@corabase/types";

import { createPostgresWebSocket } from "../src/websocket";
import { fakeAuthAdapter } from "./helpers/spg-c-socket";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    rls: "admin-only"
});

interface Frame { type: string; requestId?: string; subscriptionId?: string; rows?: Array<{ id: number }> }

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let stand: PgliteStand;
let server: http.Server;
let ws: WebSocket;
let clock: jest.SpyInstance | undefined;
let frames: Frame[];
/** The limiter's answers still owed, oldest first. */
let asked: Array<(allowed: boolean) => void>;

const send = (type: string, payload: Record<string, unknown>, requestId?: string) => ws.send(JSON.stringify({ type, payload, requestId }));
const until = async (what: string, check: () => boolean) => {
    for (let i = 0; i < 1000 && !check(); i++) await pause(10);
    if (!check()) throw new Error(`never: ${what}`);
};
const held = () => [...stand.realtime.subscriptions.values()].map(subscription => subscription.subscriptionId).sort();

beforeAll(async () => {
    stand = await pgliteStand([notes], "INSERT INTO notes (id, title) VALUES (1, 'one'), (2, 'two')");
}, 300_000);
afterAll(async () => { await stand?.close(); });

beforeEach(async () => {
    frames = [];
    asked = [];
    server = http.createServer();
    createPostgresWebSocket({
        server,
        realtimeService: stand.realtime,
        driver: stand.driver,
        auth: { requireAuth: true },
        authAdapter: fakeAuthAdapter({ verifyToken: async () => ({ uid: "admin", email: "", roles: ["admin"], isAdmin: true }) }),
        dataRateLimit: () => new Promise(resolve => { asked.push(allowed => resolve({ allowed, retryAfterMs: 0 })); })
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    ws = new WebSocket(`ws://127.0.0.1:${address.port}`);
    ws.on("message", data => frames.push(JSON.parse(data.toString()) as Frame));
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    send("AUTHENTICATE", { token: "t" }, "auth");
    await until("signed in", () => frames.some(frame => frame.requestId === "auth"));
    // Spend the socket's own allowance on subscribes refused without a read.
    // It comes back at one every 0.9 s, so on a slow machine it was never
    // spent: the clock stands still.
    const now = Date.now();
    clock = jest.spyOn(Date, "now").mockReturnValue(now);
    for (let i = 0; i < 1000; i++) send("subscribe_collection", { path: "notes", limit: -1, subscriptionId: "spent" });
    send("subscribe_collection", { path: "notes", limit: -1, subscriptionId: "spent" });
    await until("the limiter is asked", () => asked.length === 1);
    asked.shift()?.(false);
});
afterEach(async () => {
    clock?.mockRestore();
    ws.terminate();
    await new Promise(resolve => server.close(resolve));
    await until("the socket's subscriptions are gone", () => held().length === 0);
});

it("ends a subscription whose subscribe was still waiting on the rate limiter", async () => {
    send("subscribe_collection", { path: "notes", subscriptionId: "left" });
    send("unsubscribe", { subscriptionId: "left" });
    send("subscribe_collection", { path: "notes", subscriptionId: "stays" });
    await until("both have asked", () => asked.length === 2);
    await pause(50);
    for (const answer of asked) answer(true);
    await until("the other is open", () => held().includes("stays"));
    await pause(100);
    expect(held()).toEqual(["stays"]);
});

it("keeps the later of two subscribes under one id, whichever is let through first", async () => {
    send("subscribe_one", { path: "notes", id: 1, subscriptionId: "row" });
    send("subscribe_one", { path: "notes", id: 2, subscriptionId: "row" });
    await until("both have asked", () => asked.length === 2);
    asked[1](true);
    await pause(50);
    asked[0](true);
    await pause(200);
    expect([...stand.realtime.subscriptions.values()].map(subscription => subscription.type === "single" && String(subscription.id))).toEqual(["2"]);
});

it("does not make an unsubscribe wait for a subscribe that was refused", async () => {
    send("subscribe_collection", { path: "notes", subscriptionId: "again" });
    send("unsubscribe", { subscriptionId: "again" });
    await until("it has asked", () => asked.length === 1);
    asked[0](false);
    send("subscribe_collection", { path: "notes", subscriptionId: "again" });
    await until("it has asked again", () => asked.length === 2);
    asked[1](true);
    await until("it is open", () => held().length === 1);
    send("unsubscribe", { subscriptionId: "again" });
    await until("it is ended", () => held().length === 0);
});
