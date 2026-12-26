import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { Server } from "http";

/**
 * A socket that closes leaves no timer behind, nor the list Node kept it in.
 *
 * Each signed-in socket has a timer for the instant its token expires, unref'd
 * so that it does not hold the process up. Node keeps the list of an unref'd
 * timer that is cleared until the instant it was set for: one for every
 * socket opened within a token's lifetime, and for every token it renewed.
 * One that is ref'd again before it is cleared takes its list along.
 */
let mockWssInstance: { on: jest.Mock; clients: Set<unknown> } | null = null;
jest.mock("ws", () => ({
    WebSocketServer: jest.fn().mockImplementation(() => (mockWssInstance = { on: jest.fn(), clients: new Set() })),
    WebSocket: jest.fn()
}));

import { createPostgresWebSocket } from "../src/websocket";
import { fakeAuthAdapter, fakeDataDriver, fakeSocketRealtime } from "./helpers/spg-c-socket";

const token = (expiresInS: number) =>
    ["{}", JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInS }), "x"].map((part) => Buffer.from(part).toString("base64url")).join(".");

afterEach(() => { jest.restoreAllMocks(); });

describe("the timer for a socket's token", () => {
    it("is cleared as one the process waits for, on a renewed token and on a close", async () => {
        createPostgresWebSocket({
            server: {} as Server, realtimeService: fakeSocketRealtime(), driver: fakeDataDriver(),
            authAdapter: fakeAuthAdapter({ verifyToken: async () => ({ uid: "u1", email: "", roles: [], isAdmin: false, isAnonymous: false }) })
        });
        const set: NodeJS.Timeout[] = [];
        const start = globalThis.setTimeout;
        jest.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
            const timer = start(run, ms);
            if (ms !== undefined && ms > 60_000) set.push(timer);
            return timer;
        }) as typeof setTimeout);
        const cleared = new Map<unknown, boolean>();
        const stop = globalThis.clearTimeout;
        jest.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
            if (typeof timer === "object") cleared.set(timer, timer.hasRef());
            stop(timer);
        });

        const handlers = new Map<string, (...args: unknown[]) => unknown>();
        const ws = { on: (event: string, run: (...args: unknown[]) => unknown) => handlers.set(event, run), send: jest.fn(), close: jest.fn() };
        const connection = mockWssInstance!.on.mock.calls.find((call) => call[0] === "connection")![1] as (socket: unknown) => void;
        connection(ws);
        for (const lifetime of [3600, 7200]) {
            await handlers.get("message")!(Buffer.from(JSON.stringify({ type: "AUTHENTICATE", requestId: "a", payload: { token: token(lifetime) } })));
        }
        expect(set).toHaveLength(2);
        expect(set.map((timer) => cleared.get(timer))).toEqual([true, undefined]);
        expect(set[1].hasRef()).toBe(false);
        handlers.get("close")!(1000);
        expect(set.map((timer) => cleared.get(timer))).toEqual([true, true]);
    });
});
