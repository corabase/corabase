import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import type { AuthenticatedUser } from "@corabase/types";
import type { Server } from "http";
import { createPostgresWebSocket } from "../src/websocket";
import { fakeAuthAdapter, fakeClientSocket, fakeDataDriver, fakeSocketRealtime, lastFrameSent, listenerOn, type FakeClientSocket } from "./helpers/spg-c-socket";

/**
 * A data frame that leaves out the row or the table it is about is the
 * client's mistake, answered as one; it is not a fault of the server's.
 */

let mockWss: Pick<FakeClientSocket, "on"> & { clients: Set<unknown> };
let driver: ReturnType<typeof fakeDataDriver>;
let realtime: ReturnType<typeof fakeSocketRealtime>;

jest.mock("ws", () => ({
    WebSocketServer: jest.fn(() => mockWss),
    WebSocket: jest.fn()
}));

const admin: AuthenticatedUser = { uid: "admin", roles: ["admin"], email: "admin@example.test", isAdmin: true };

beforeEach(() => {
    mockWss = { on: fakeClientSocket().on, clients: new Set() };
    driver = fakeDataDriver();
    realtime = fakeSocketRealtime();
    createPostgresWebSocket({
        server: {} as Server,
        realtimeService: realtime,
        driver,
        auth: { requireAuth: true },
        authAdapter: fakeAuthAdapter({ verifyToken: async () => admin })
    });
});

afterEach(() => {
    listenerOn(mockWss, "close")();
});

async function answer(frame: { type: string; payload?: unknown }): Promise<unknown> {
    const ws = fakeClientSocket();
    listenerOn(mockWss, "connection")(ws);
    const send = (sent: unknown) => listenerOn(ws, "message")(Buffer.from(JSON.stringify(sent)));
    await send({ type: "AUTHENTICATE", requestId: "a", payload: { token: "t", client: "js/99.0.0" } });
    await send({ requestId: "1", ...frame });
    return lastFrameSent(ws);
}

describe("a data frame without what it addresses", () => {
    it.each<{ type: string; payload?: unknown }>([
        { type: "DELETE" },
        { type: "DELETE", payload: {} },
        { type: "DELETE", payload: { path: "posts", id: "1" } },
        { type: "DELETE", payload: { row: { path: "posts" } } },
        { type: "DELETE", payload: { row: { path: "posts", id: null } } },
        { type: "DELETE", payload: { row: { id: "1" } } },
        { type: "FETCH_ONE" },
        { type: "FETCH_ONE", payload: { path: "posts" } },
        { type: "FETCH_ONE", payload: { id: "1" } },
        { type: "FETCH_COLLECTION" },
        { type: "FETCH_COLLECTION", payload: {} },
        { type: "COUNT" },
        { type: "COUNT", payload: { path: 7 } },
        { type: "SAVE" },
        { type: "SAVE", payload: { values: {}, status: "new" } },
        { type: "CHECK_UNIQUE_FIELD" },
        { type: "CHECK_UNIQUE_FIELD", payload: { path: "posts", value: "x" } },
        { type: "subscribe_collection" },
        { type: "subscribe_one" }
    ])("$type $payload is a bad request", async frame => {
        expect(await answer(frame)).toMatchObject({ requestId: "1", payload: { error: { code: "BAD_REQUEST" } } });
        for (const reached of [driver.delete, driver.save, driver.fetchOne, driver.fetchCollection, driver.checkUniqueField, realtime.handleClientMessage]) {
            expect(reached).not.toHaveBeenCalled();
        }
    });
});
