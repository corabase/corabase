import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import type { AuthenticatedUser } from "@corabase/types";
import type { Server } from "http";
import { createPostgresWebSocket } from "../src/websocket";
import { fakeAuthAdapter, fakeClientSocket, fakeDataDriver, fakeSocketRealtime, listenerOn, type FakeClientSocket } from "./helpers/spg-c-socket";

/**
 * A socket acting as somebody else writes only where both the administrator's
 * session and the user it acts as may write.
 */

let mockWss: Pick<FakeClientSocket, "on"> & { clients: Set<unknown> };

jest.mock("ws", () => ({
    WebSocketServer: jest.fn(() => mockWss),
    WebSocket: jest.fn()
}));

const person = (uid: string, roles: string[], scopes?: string[]): AuthenticatedUser =>
    ({ uid, roles, email: `${uid}@example.test`, isAdmin: roles.includes("admin"), ...(scopes ? { scopes } : {}) });

const people = new Map([
    person("admin", ["admin"]),
    person("reader", ["admin"], ["data:read"]),
    person("plain", ["editor"]),
    person("narrow", ["editor"], ["data:read"])
].map(user => [user.uid, user]));
const find = async (name: string) => people.get(name) ?? null;

beforeEach(() => {
    mockWss = { on: fakeClientSocket().on, clients: new Set() };
    createPostgresWebSocket({
        server: {} as Server,
        realtimeService: fakeSocketRealtime(),
        driver: fakeDataDriver(),
        auth: { requireAuth: true },
        authAdapter: fakeAuthAdapter({ verifyToken: find, resolveUser: find })
    });
});

afterEach(() => {
    listenerOn(mockWss, "close")();
});

async function save(token: string, impersonate?: string): Promise<unknown> {
    const ws = fakeClientSocket();
    listenerOn(mockWss, "connection")(ws);
    const send = (frame: unknown) => listenerOn(ws, "message")(Buffer.from(JSON.stringify(frame)));
    await send({ type: "AUTHENTICATE", requestId: "a", payload: { token, impersonate } });
    await send({ type: "SAVE", requestId: "s", payload: { path: "posts", id: "1", values: {}, status: "existing" } });
    const sent = ws.send.mock.calls.map(([data]) => String(data));
    expect(sent.some(data => data.includes("AUTH_SUCCESS"))).toBe(true);
    return sent.some(data => data.includes("SCOPE_MISSING")) ? "refused" : "let through";
}

describe("a write on a socket that acts as somebody else", () => {
    it.each([
        ["admin", "plain", "let through"],
        ["admin", "narrow", "refused"],
        ["reader", "plain", "refused"],
        ["reader", undefined, "refused"]
    ])("%s as %s is %s", async (token, impersonate, expected) => {
        expect(await save(token, impersonate)).toBe(expected);
    });
});
