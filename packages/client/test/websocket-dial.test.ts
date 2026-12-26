import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { WebSocket as WsWebSocket } from "ws";
import { CorabaseWebSocketClient } from "../src/websocket";

/**
 * However a dial ends, or does not, the next one follows.
 *
 * The next dial was arranged by the socket's `close` alone. Node 22's built-in
 * WebSocket fires `error` for a refused dial and never `close`, so after a
 * server restart the client made one attempt and stayed disconnected; and a
 * dial that nothing answers (a dropped SYN, a proxy holding the upgrade) fires
 * neither.
 */

type Ending = "error" | "error, close" | "close" | "nothing" | "open";

class Dial {
    static all: Dial[] = [];
    static ending: Ending = "open";
    static readonly OPEN = 1;
    readyState = 0;
    onopen: ((event?: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event?: unknown) => void) | null = null;
    onerror: ((event?: unknown) => void) | null = null;
    sent: string[] = [];
    closed = false;
    constructor() {
        Dial.all.push(this);
        const ending = Dial.ending;
        setTimeout(() => {
            if (ending === "open") {
                this.readyState = 1;
                this.onopen?.();
            }
            if (ending.startsWith("error")) this.onerror?.({ type: "error" });
            if (ending.endsWith("close")) {
                this.readyState = 3;
                this.onclose?.({ code: 1006 });
            }
        }, 5);
    }
    send(data: string) { this.sent.push(data); }
    close() { this.closed = true; }
}

let client: CorabaseWebSocketClient;

describe("a dial that fails", () => {
    beforeEach(() => {
        Dial.all = [];
        Dial.ending = "open";
        jest.useFakeTimers();
        for (const level of ["log", "debug", "warn", "error"] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
        client = new CorabaseWebSocketClient({ websocketUrl: "ws://test", WebSocket: Dial });
        client.listenCollection({ path: "items" }, () => undefined, () => undefined);
    });
    afterEach(() => {
        client.disconnect(true);
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it.each(["error", "error, close", "close", "nothing"] as const)("with %s is followed by one dial, and that by the next, until one connects", async (ending) => {
        const causes: unknown[] = [];
        client.on("disconnect", (info) => causes.push(info));
        await jest.advanceTimersByTimeAsync(20);
        expect(client.state).toBe("connected");

        Dial.ending = ending;
        Dial.all[0].onclose?.({ code: 1006 });
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        const failed = Dial.all.length - 1;
        // At most a 30 s wait and 30 s of dialling each; never two at a time.
        expect(failed).toBeGreaterThanOrEqual(9);
        expect(causes.length).toBeGreaterThanOrEqual(failed);
        expect(causes.length).toBeLessThanOrEqual(failed + 1);

        Dial.ending = "open";
        await jest.advanceTimersByTimeAsync(61_000);
        expect(client.state).toBe("connected");
        const dials = Dial.all.length;
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        expect(Dial.all).toHaveLength(dials);
        expect(Dial.all.at(-1)?.sent.filter((frame) => frame.includes("subscribe_collection"))).toHaveLength(1);
    });

    it("keeps the close's own code when it follows the error", async () => {
        await jest.advanceTimersByTimeAsync(20);
        const codes: unknown[] = [];
        client.on("disconnect", (info) => codes.push(info));
        Dial.ending = "error, close";
        Dial.all[0].onclose?.({ code: 1012 });
        await jest.advanceTimersByTimeAsync(2_100);
        // The wait is random: there may have been a second dial.
        expect(codes.length).toBeGreaterThanOrEqual(2);
        expect(codes[0]).toMatchObject({ code: 1012 });
        for (const failed of codes.slice(1)) expect(failed).toMatchObject({ code: 1006 });
    });

    it("does nothing to the socket that took its place, whatever it still says", async () => {
        await jest.advanceTimersByTimeAsync(20);
        Dial.ending = "nothing";
        Dial.all[0].onclose?.({ code: 1006 });
        await jest.advanceTimersByTimeAsync(2_100);
        const hung = Dial.all[1];
        const { onopen, onmessage, onclose, onerror } = hung;
        Dial.ending = "open";
        await jest.advanceTimersByTimeAsync(40_000);
        expect(client.state).toBe("connected");
        expect(hung.closed).toBe(true);

        const dials = Dial.all.length;
        const sent = Dial.all.at(-1)?.sent.length;
        const said: string[] = [];
        for (const event of ["connect", "reconnect", "disconnect", "error"] as const) client.on(event, () => said.push(event));
        for (const late of [onopen, onerror, onclose]) late?.();
        onmessage?.({ data: "{\"type\":\"hello\"}" });
        for (const late of [hung.onopen, hung.onerror, hung.onclose]) late?.();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(said).toEqual([]);
        expect(client.state).toBe("connected");
        expect(Dial.all).toHaveLength(dials);
        expect(Dial.all.at(-1)?.sent).toHaveLength(sent ?? -1);
    });

    it("leaves no timer behind a client that was closed while dialling", async () => {
        Dial.ending = "nothing";
        await jest.advanceTimersByTimeAsync(20);
        client.disconnect(true);
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe("a real socket that is refused", () => {
    const builtIn = globalThis.WebSocket;
    it.each([["ws", WsWebSocket], ["the runtime's own", builtIn]])("is dialled again (%s)", async (_name, WebSocket) => {
        if (!WebSocket) return; // Node 20 has none.
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        const dialled = jest.fn();
        const Counted = new Proxy(WebSocket, { construct: (target, args) => { dialled(); return Reflect.construct(target, args); } });
        const real = new CorabaseWebSocketClient({ websocketUrl: "ws://127.0.0.1:1", WebSocket: Counted });
        real.listenCollection({ path: "items" }, () => undefined, () => undefined);
        await new Promise((resolve) => setTimeout(resolve, 3_500));
        const dials = dialled.mock.calls.length;
        real.disconnect(true);
        jest.restoreAllMocks();
        expect(dials).toBeGreaterThanOrEqual(2);
        expect(dials).toBeLessThan(10);
    }, 10_000);

    // `ws` answers `close()` on a socket still connecting with an `error`
    // event, which ends the process when nothing listens for it.
    it("may be closed while it is connecting", async () => {
        const real = new CorabaseWebSocketClient({ websocketUrl: "ws://127.0.0.1:1", WebSocket: WsWebSocket });
        real.listenCollection({ path: "items" }, () => undefined, () => undefined);
        real.disconnect(true);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(real.state).toBe("closed");
    });
});
