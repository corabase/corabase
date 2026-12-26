import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import { CorabaseWebSocketClient } from "../src/websocket";

/**
 * Regression tests for subscriptions that never load.
 *
 * `subscribe_collection` / `subscribe_one` are fire-and-forget on the wire —
 * they carry no response envelope, so they are not covered by the
 * `pendingRequests` timeout that guards ordinary requests. That left three ways
 * for a view to spin forever with no error, all reproduced below:
 *
 *  1. the subscribe send itself failed (a token refresh losing a cold-load race
 *     rejects it), leaving a registration nothing would ever answer;
 *  2. every later listener for the same params attached to that dead
 *     registration and issued no subscribe of its own;
 *  3. a subscribe that reached the server but got no reply had no watchdog.
 *
 * Only a page reload cleared it, because the registration lives in memory.
 */

class MockWebSocket {
    static instances: MockWebSocket[] = [];
    url: string;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    sentMessages: string[] = [];

    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    constructor(url: string) {
        this.url = url;
        MockWebSocket.instances.push(this);
        setTimeout(() => {
            this.readyState = MockWebSocket.OPEN;
            if (this.onopen) this.onopen();
        }, 10);
    }

    send(data: string) { this.sentMessages.push(data); }
    close() { this.readyState = MockWebSocket.CLOSED; if (this.onclose) this.onclose(); }
}

let createdClients: CorabaseWebSocketClient[] = [];

/** See the note on the same helper in websocket.test.ts: the constructor no
 *  longer dials, so a test that wants a socket asks for one. */
function createClient(opts?: Partial<ConstructorParameters<typeof CorabaseWebSocketClient>[0]>) {
    const client = new CorabaseWebSocketClient({
        websocketUrl: "ws://localhost:1234",
        WebSocket: MockWebSocket,
        ...opts
    });
    client.ensureConnected();
    createdClients.push(client);
    return client;
}

function getWs(): MockWebSocket {
    return MockWebSocket.instances[MockWebSocket.instances.length - 1];
}

/**
 * Let queued promise callbacks run without advancing the clock — the subscribe
 * send rejects on the microtask queue, and advancing timers here would trip the
 * watchdog under test.
 */
async function flush() {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

function subscribeFrames(ws: MockWebSocket, type = "subscribe_collection") {
    return ws.sentMessages.map(m => JSON.parse(m)).filter(m => m.type === type);
}

/** Deliver the server's initial payload for a subscribe frame. */
function deliverRows(ws: MockWebSocket, subscriptionId: string, rows: Record<string, unknown>[]) {
    ws.onmessage!({ data: JSON.stringify({ type: "collection_update", subscriptionId, rows }) });
}

describe("Subscription resilience", () => {
    beforeEach(() => {
        MockWebSocket.instances = [];
        createdClients = [];
        jest.useFakeTimers();
        jest.spyOn(console, "log").mockImplementation(() => {});
        jest.spyOn(console, "error").mockImplementation(() => {});
        jest.spyOn(console, "warn").mockImplementation(() => {});
        jest.spyOn(console, "debug").mockImplementation(() => {});
    });

    afterEach(() => {
        createdClients.forEach(c => c.disconnect());
        createdClients = [];
        MockWebSocket.instances.forEach(ws => {
            ws.onclose = null;
            ws.onerror = null;
            ws.onmessage = null;
            ws.onopen = null;
            ws.close();
        });
        MockWebSocket.instances = [];
        jest.clearAllTimers();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    // -----------------------------------------------------------------------
    // The reported bug: a view stuck loading until reload
    // -----------------------------------------------------------------------
    describe("a subscribe that never lands", () => {
        it("does not poison the params: a later listener re-subscribes and loads", async () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            // Mount #1 — force the subscribe to fail the way a lost auth race does.
            const onUpdate1 = jest.fn();
            const onError1 = jest.fn();
            ws.send = () => { throw new Error("send failed"); };
            const unsub1 = client.listenCollection({ path: "products" }, onUpdate1, onError1);
            await flush();

            expect(onError1).toHaveBeenCalled();
            unsub1();

            // Mount #2 — same params, healthy socket.
            ws.send = MockWebSocket.prototype.send.bind(ws);
            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate2);
            await flush();

            const frames = subscribeFrames(ws);
            expect(frames).toHaveLength(1); // it actually re-subscribed

            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "p1" }]);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "p1" }], undefined);
        });

        it("reports the failure to every listener, not just the one that created it", async () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onErrorA = jest.fn();
            const onErrorB = jest.fn();

            // Two listeners share one registration; the send then fails.
            ws.send = () => { throw new Error("send failed"); };
            client.listenCollection({ path: "products" }, jest.fn(), onErrorA);
            client.listenCollection({ path: "products" }, jest.fn(), onErrorB);
            await flush();

            expect(onErrorA).toHaveBeenCalled();
            expect(onErrorB).toHaveBeenCalled();
        });

        it("still re-subscribes when the failed listener never unmounted", async () => {
            // The stuck view stays on screen; a second component mounting the
            // same collection must not silently attach to the dead entry.
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            ws.send = () => { throw new Error("send failed"); };
            client.listenCollection({ path: "products" }, jest.fn(), jest.fn());
            await flush();

            ws.send = MockWebSocket.prototype.send.bind(ws);
            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate2);
            await flush();

            const frames = subscribeFrames(ws);
            expect(frames).toHaveLength(1);
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "p1" }]);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "p1" }], undefined);
        });
    });

    // -----------------------------------------------------------------------
    // Watchdog: a subscribe that reaches the server and gets no answer
    // -----------------------------------------------------------------------
    describe("subscribe watchdog", () => {
        it("errors instead of hanging when the initial payload never arrives", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            expect(subscribeFrames(ws)).toHaveLength(1);
            expect(onError).not.toHaveBeenCalled(); // still legitimately loading

            jest.advanceTimersByTime(30000);

            expect(onError).toHaveBeenCalled();
            expect(onError.mock.calls[0][0]).toMatchObject({ code: "SUBSCRIPTION_TIMEOUT" });
        });

        it("stands down once the initial payload arrives", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onUpdate = jest.fn();
            const onError = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate, onError);

            const frames = subscribeFrames(ws);
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "p1" }]);

            jest.advanceTimersByTime(60000);

            expect(onUpdate).toHaveBeenCalledTimes(1);
            expect(onError).not.toHaveBeenCalled(); // no spurious timeout
        });

        it("lets a later listener retry after a timed-out subscribe", async () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            client.listenCollection({ path: "products" }, jest.fn(), jest.fn());
            jest.advanceTimersByTime(30000);

            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate2);
            await flush();

            const frames = subscribeFrames(ws);
            expect(frames).toHaveLength(2); // fresh attempt, not a dead attach
            deliverRows(ws, frames[1].payload.subscriptionId, [{ id: "p1" }]);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "p1" }], undefined);
        });

        it("does not time out a subscribe that was queued before the socket opened", () => {
            // The frame sits in the queue until connect, and reconnect backoff can
            // outlast the timeout — starting the clock at request time would kill
            // a subscription that was never actually on the wire.
            const client = createClient();
            // No runAllTimers: the socket has not opened yet.
            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            jest.advanceTimersByTime(29000); // still offline, must not count
            expect(onError).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1000); // socket opens, queue flushes
            const ws = getWs();
            const frames = subscribeFrames(ws);
            expect(frames).toHaveLength(1);
            expect(onError).not.toHaveBeenCalled();

            // The clock starts now.
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "p1" }]);
            jest.advanceTimersByTime(60000);
            expect(onError).not.toHaveBeenCalled();
        });

        it("does not fire while the socket is down and reconnecting", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            ws.onclose!(); // drop before the payload arrives
            jest.advanceTimersByTime(30000);

            // The reconnect path owns re-subscribing; the watchdog must not
            // tear the subscription down underneath it.
            expect(onError).not.toHaveBeenCalled();
        });
    });

    // -----------------------------------------------------------------------
    // Server-reported subscription errors
    // -----------------------------------------------------------------------
    describe("server subscription errors", () => {
        it("surfaces the error and allows a later listener to retry", async () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            const frames = subscribeFrames(ws);
            ws.onmessage!({ data: JSON.stringify({
                type: "error",
                subscriptionId: frames[0].payload.subscriptionId,
                payload: { error: { message: "Table not found: 'products'", code: "NOT_FOUND" } },
                error: "Table not found: 'products'"
            }) });

            expect(onError).toHaveBeenCalled();

            // A remount re-issues the subscribe rather than hanging.
            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate2);
            await flush();

            const after = subscribeFrames(ws);
            expect(after).toHaveLength(2);
            deliverRows(ws, after[1].payload.subscriptionId, [{ id: "p1" }]);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "p1" }], undefined);
        });

        // The server's refetch failed: the rows cached here are from before the
        // change it was for. A second listener was handed them as current.
        it.each(["collection", "row"] as const)("a %s that had loaded and then failed is asked for again by the next listener, not served from the cache", async (kind) => {
            const client = createClient();
            jest.advanceTimersByTime(20);
            const ws = getWs();
            const frame = kind === "collection" ? "subscribe_collection" : "subscribe_one";
            const deliver = (subscriptionId: string, title: string) => ws.onmessage!({
                data: JSON.stringify(kind === "collection"
                    ? { type: "collection_update", subscriptionId, rows: [{ id: 1, title }] }
                    : { type: "single_update", subscriptionId, row: { id: 1, title } })
            });
            const listen = () => {
                const heard: string[] = [];
                const onError = (error: Error) => heard.push(`error ${Reflect.get(error, "code")}`);
                if (kind === "collection") client.listenCollection({ path: "posts" }, (rows) => heard.push(String(rows[0].title)), onError);
                else client.listenOne({ path: "posts", id: 1 }, (row) => heard.push(String(row?.title)), onError);
                return heard;
            };

            const first = listen();
            await flush();
            const id = subscribeFrames(ws, frame)[0].payload.subscriptionId;
            deliver(id, "before");
            ws.onmessage!({ data: JSON.stringify({ type: "error", subscriptionId: id, payload: { error: { message: "busy", code: "DATABASE_UNAVAILABLE" } } }) });

            const second = listen();
            await flush();
            expect(second).toEqual([]);
            expect(subscribeFrames(ws, frame)).toHaveLength(2);

            // Held up past the watchdog, the subscribe still has an answer to
            // come, and both listeners are there for it.
            jest.advanceTimersByTime(31_000);
            deliver(id, "after");
            expect(first).toEqual(["before", "error DATABASE_UNAVAILABLE", "error SUBSCRIPTION_TIMEOUT", "after"]);
            expect(second).toEqual(["error SUBSCRIPTION_TIMEOUT", "after"]);
        });

        it("does not swallow a subscription error carrying a non-string payload", () => {
            // A malformed frame must still reach the listener: throwing inside
            // the message handler would be caught by the onmessage try/catch and
            // leave the view spinning with no error at all.
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            const frames = subscribeFrames(ws);
            ws.onmessage!({ data: JSON.stringify({
                type: "ERROR",
                subscriptionId: frames[0].payload.subscriptionId,
                error: { message: "boom", code: "NOT_FOUND" }
            }) });

            expect(onError).toHaveBeenCalled();
        });
    });

    // -----------------------------------------------------------------------
    // Existing behaviour that must not regress
    // -----------------------------------------------------------------------
    describe("healthy subscriptions are unaffected", () => {
        it("still deduplicates concurrent listeners into one subscribe", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onUpdate1 = jest.fn();
            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "users" }, onUpdate1);
            client.listenCollection({ path: "users" }, onUpdate2);

            // The second listener joins a subscribe genuinely in flight — it must
            // not issue a duplicate.
            expect(subscribeFrames(ws)).toHaveLength(1);

            const frames = subscribeFrames(ws);
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "u1" }]);

            expect(onUpdate1).toHaveBeenCalledWith([{ id: "u1" }], undefined);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "u1" }], undefined);
        });

        it("still serves cached rows to a late joiner without re-subscribing", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            client.listenCollection({ path: "users" }, jest.fn());
            const frames = subscribeFrames(ws);
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "u1" }]);

            const late = jest.fn();
            client.listenCollection({ path: "users" }, late);

            expect(late).toHaveBeenCalledWith([{ id: "u1" }], undefined);
            expect(subscribeFrames(ws)).toHaveLength(1); // no extra frame
        });

        it("still unsubscribes from the backend when the last listener leaves", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const unsub1 = client.listenCollection({ path: "users" }, jest.fn());
            const unsub2 = client.listenCollection({ path: "users" }, jest.fn());

            const frames = subscribeFrames(ws);
            deliverRows(ws, frames[0].payload.subscriptionId, [{ id: "u1" }]);

            unsub1();
            expect(ws.sentMessages.filter(m => m.includes("unsubscribe"))).toHaveLength(0);

            unsub2();
            expect(ws.sentMessages.filter(m => m.includes("unsubscribe"))).toHaveLength(1);
        });

        it("a stale unsubscribe does not tear down a newer registration", async () => {
            // Mount #1's subscribe fails and is dropped; mount #2 registers
            // afresh. Unmounting #1 afterwards must not delete #2's entry.
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            ws.send = () => { throw new Error("send failed"); };
            const unsub1 = client.listenCollection({ path: "products" }, jest.fn(), jest.fn());
            await flush();

            ws.send = MockWebSocket.prototype.send.bind(ws);
            const onUpdate2 = jest.fn();
            client.listenCollection({ path: "products" }, onUpdate2);
            await flush();

            unsub1(); // late teardown of the dead registration

            const frames = subscribeFrames(ws);
            deliverRows(ws, frames[frames.length - 1].payload.subscriptionId, [{ id: "p1" }]);
            expect(onUpdate2).toHaveBeenCalledWith([{ id: "p1" }], undefined); // #2 survived
        });
    });

    // -----------------------------------------------------------------------
    // Row subscriptions share the machinery
    // -----------------------------------------------------------------------
    describe("listenOne", () => {
        it("does not poison the params after a failed subscribe", async () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            ws.send = () => { throw new Error("send failed"); };
            const onError1 = jest.fn();
            client.listenOne({ path: "products", id: "p1" }, jest.fn(), onError1);
            await flush();
            expect(onError1).toHaveBeenCalled();

            ws.send = MockWebSocket.prototype.send.bind(ws);
            const onUpdate2 = jest.fn();
            client.listenOne({ path: "products", id: "p1" }, onUpdate2);
            await flush();

            const frames = subscribeFrames(ws, "subscribe_one");
            expect(frames).toHaveLength(1);

            ws.onmessage!({ data: JSON.stringify({
                type: "single_update",
                subscriptionId: frames[0].payload.subscriptionId,
                row: { id: "p1" }
            }) });
            expect(onUpdate2).toHaveBeenCalledWith({ id: "p1" });
        });

        it("errors instead of hanging when the initial row never arrives", () => {
            const client = createClient();
            jest.runAllTimers();
            getWs();

            const onError = jest.fn();
            client.listenOne({ path: "products", id: "p1" }, jest.fn(), onError);

            jest.advanceTimersByTime(30000);

            expect(onError).toHaveBeenCalled();
            expect(onError.mock.calls[0][0]).toMatchObject({ code: "SUBSCRIPTION_TIMEOUT" });
        });
    });

    // -----------------------------------------------------------------------
    // Not now, said by a server whose socket is healthy
    // -----------------------------------------------------------------------
    describe.each(["listenCollection", "listenOne"] as const)("%s, refused for now on a healthy socket", (kind) => {
        const type = kind === "listenCollection" ? "subscribe_collection" : "subscribe_one";
        const hold = (client: CorabaseWebSocketClient) => {
            const onUpdate = jest.fn();
            const onError = jest.fn();
            const stop = kind === "listenCollection"
                ? client.listenCollection({ path: "products" }, onUpdate, onError)
                : client.listenOne({ path: "products", id: "p1" }, onUpdate, onError);
            return { onUpdate, onError, stop };
        };
        const connected = () => {
            const client = createClient();
            jest.advanceTimersByTime(10);
            return { client, ws: getWs() };
        };
        const lastId = (ws: MockWebSocket): string => subscribeFrames(ws, type).at(-1).payload.subscriptionId;
        /** Refused before the realtime service saw the frame: by request id alone, and nothing is held for it. */
        const turnAway = (ws: MockWebSocket, code: string) =>
            ws.onmessage!({ data: JSON.stringify({ type: "ERROR", requestId: lastId(ws), payload: { error: { message: code, code } } }) });
        /** A read that failed, of a subscription the server holds and reads again by itself. */
        const failRead = (ws: MockWebSocket, code: string) =>
            ws.onmessage!({ data: JSON.stringify({ type: "error", subscriptionId: lastId(ws), payload: { error: { message: code, code } } }) });
        const answer = (ws: MockWebSocket) => ws.onmessage!({ data: JSON.stringify(kind === "listenCollection"
            ? { type: "collection_update", subscriptionId: lastId(ws), rows: [{ id: "p1" }] }
            : { type: "single_update", subscriptionId: lastId(ws), row: { id: "p1" } }) });

        it.each(["RATE_LIMITED", "DATABASE_UNAVAILABLE", "ROLE_LOOKUP_FAILED"])("%s: is asked for again until it is answered, and its listener told once", (code) => {
            const { client, ws } = connected();
            const { onUpdate, onError } = hold(client);
            const askedAt: number[] = [];
            const start = Date.now();
            for (let asked = 1; asked <= 8; asked++) {
                for (let waited = 0; subscribeFrames(ws, type).length < asked && waited < 31_000; waited += 50) jest.advanceTimersByTime(50);
                expect(subscribeFrames(ws, type)).toHaveLength(asked);
                askedAt.push(Date.now() - start);
                turnAway(ws, code);
            }
            for (let i = 1; i < askedAt.length; i++) expect(askedAt[i] - askedAt[i - 1]).toBeGreaterThanOrEqual(200);
            expect(onError).toHaveBeenCalledTimes(1);

            jest.advanceTimersByTime(31_000);
            answer(ws);
            expect(onUpdate).toHaveBeenCalledTimes(1);
            const asked = subscribeFrames(ws, type).length;
            jest.advanceTimersByTime(300_000);
            expect(subscribeFrames(ws, type)).toHaveLength(asked);
        });

        it("a failed send is made again", async () => {
            const { client, ws } = connected();
            ws.send = () => { throw new Error("send failed"); };
            hold(client);
            await flush();
            ws.send = MockWebSocket.prototype.send.bind(ws);
            jest.advanceTimersByTime(2_000);
            expect(subscribeFrames(ws, type)).toHaveLength(1);
        });

        it("is not asked for again when the server holds it and reads again by itself", () => {
            const { client, ws } = connected();
            const { onUpdate, onError } = hold(client);
            failRead(ws, "DATABASE_UNAVAILABLE");
            jest.advanceTimersByTime(300_000);
            expect(subscribeFrames(ws, type)).toHaveLength(1);
            answer(ws);
            expect(onUpdate).toHaveBeenCalledTimes(1);
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it("is not asked for again when the server has not answered: its answer is still to come", () => {
            const { client, ws } = connected();
            const { onUpdate, onError } = hold(client);
            jest.advanceTimersByTime(300_000);
            expect(onError).toHaveBeenCalledTimes(1);
            expect(subscribeFrames(ws, type)).toHaveLength(1);
            answer(ws);
            expect(onUpdate).toHaveBeenCalledTimes(1);
        });

        it.each(["SCOPE_MISSING", "INVALID_LIMIT"])("%s is final", (code) => {
            const { client, ws } = connected();
            hold(client);
            turnAway(ws, code);
            jest.advanceTimersByTime(300_000);
            expect(subscribeFrames(ws, type)).toHaveLength(1);
        });

        it("is not asked for again once nobody listens, nor twice when somebody else starts to", () => {
            const { client, ws } = connected();
            const first = hold(client);
            turnAway(ws, "RATE_LIMITED");
            const second = hold(client);
            expect(subscribeFrames(ws, type)).toHaveLength(2);
            jest.advanceTimersByTime(20_000);
            expect(subscribeFrames(ws, type)).toHaveLength(2);

            turnAway(ws, "RATE_LIMITED");
            first.stop();
            second.stop();
            jest.advanceTimersByTime(300_000);
            expect(subscribeFrames(ws, type)).toHaveLength(2);
        });

        it("is asked for once by the next socket, not by the wait of the last", () => {
            const { client, ws } = connected();
            hold(client);
            turnAway(ws, "RATE_LIMITED");
            ws.close();
            for (let waited = 0; waited < 10_000; waited += 50) jest.advanceTimersByTime(50);
            expect(getWs()).not.toBe(ws);
            expect(subscribeFrames(ws, type)).toHaveLength(1);
            expect(subscribeFrames(getWs(), type)).toHaveLength(1);
        });
    });

    // -----------------------------------------------------------------------
    // Giving up on reconnection
    // -----------------------------------------------------------------------
    describe("when reconnection is abandoned", () => {
        it("fails subscriptions that never loaded instead of leaving them spinning", () => {
            const client = createClient();
            jest.runAllTimers();
            const ws = getWs();

            const onError = jest.fn();
            client.listenCollection({ path: "products" }, jest.fn(), onError);

            // Burn through every reconnection attempt.
            for (let i = 0; i < 10; i++) {
                const current = getWs();
                if (current.onclose) current.onclose();
                jest.runAllTimers();
            }

            expect(onError).toHaveBeenCalled();
            void ws;
        });
    });
});
