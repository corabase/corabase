/**
 * The socket's error frames, against the published schema
 * (`website/public/schemas/socket-error-frame.json`).
 *
 * Three frame types carry errors: `AUTH_ERROR` and `ERROR` from the socket
 * server, `error` from the realtime service. An SDK of 0.43 or later — as its
 * `AUTHENTICATE` names it — is sent all three in one shape: `payload.error` is
 * `{ message, code }`, and the routing fields are said once, at the top. Any
 * other socket is sent the frames it always was, which the schema does not
 * describe: that is the gate.
 */
import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { configureJwt, createBuiltinAuthAdapter } from "@corabase/server";
import { createPostgresWebSocket } from "../src/websocket";
import type { SocketRealtimeService } from "../src/websocket";
import { RealtimeService } from "../src/services/realtimeService";
import type { AuthRepository } from "../../server/src/auth/interfaces";
import { MemoryAuthStore } from "../../server/test/helpers/memory-auth-store";
import { schemaViolations, wireSchema } from "../../server/test/helpers/wire-schemas";
import { fakeDataDriver, fakeRealtimeSocket, fakeSocketRealtime } from "./helpers/spg-c-socket";
import { FixtureTableRegistry } from "./helpers/tables";
import { recordingDb } from "./helpers/spg-c-db";

const frameSchema = wireSchema("socket-error-frame.json");
const NEW_CLIENT = "js/0.43.0";
const OLD_CLIENT = "js/0.42.0";

type Frame = Record<string, unknown> & { type?: string; payload?: { error?: unknown; channel?: unknown } };

// ── the socket server: AUTH_ERROR and ERROR ────────────────────────────────

const authRepository: AuthRepository = { ...new MemoryAuthStore().repo() };
const servers: Server[] = [];

beforeAll(() => {
    configureJwt({ secret: "socket-error-frames-test-secret-0123456789", accessExpiresIn: "1h" });
});

afterEach(async () => {
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    jest.restoreAllMocks();
});

async function socketServer(realtime: SocketRealtimeService = fakeSocketRealtime()): Promise<number> {
    const server = createServer();
    servers.push(server);
    createPostgresWebSocket({
        server,
        realtimeService: realtime,
        driver: fakeDataDriver(),
        auth: { requireAuth: true },
        authAdapter: createBuiltinAuthAdapter({ authRepository })
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    return (server.address() as AddressInfo).port;
}

/** Send `frames` in turn on one socket, each answered before the next; the answers. */
function exchange(port: number, frames: Record<string, unknown>[]): Promise<Frame[]> {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
        const answers: Frame[] = [];
        const timer = setTimeout(() => { socket.terminate(); reject(new Error(`answered ${answers.length} of ${frames.length}`)); }, 5000);
        const next = () => {
            if (answers.length === frames.length) {
                clearTimeout(timer);
                socket.terminate();
                resolve(answers);
                return;
            }
            socket.send(JSON.stringify(frames[answers.length]));
        };
        socket.once("error", reject);
        socket.once("open", next);
        socket.on("message", (data) => {
            answers.push(JSON.parse(String(data)) as Frame);
            next();
        });
    });
}

const authenticate = (client: string | undefined) =>
    ({ type: "AUTHENTICATE", requestId: "auth_1", payload: { token: "not-a-token", ...(client ? { client } : {}) } });
const broadcast = { type: "broadcast", requestId: "b_1", payload: { channel: "doc:1", event: "op", payload: {} } };

describe("the socket server's error frames", () => {
    it("an SDK of 0.43 or later: AUTH_ERROR and a channel's ERROR are the schema's frame", async () => {
        const port = await socketServer();
        const [authError, channelError] = await exchange(port, [authenticate(NEW_CLIENT), broadcast]);

        expect(authError.type).toBe("AUTH_ERROR");
        expect(schemaViolations(frameSchema, authError)).toEqual([]);
        expect(channelError.type).toBe("ERROR");
        expect(channelError.channel).toBe("doc:1");
        expect(schemaViolations(frameSchema, channelError)).toEqual([]);
    });

    it("an older SDK, or one that never says: the channel is in the payload too, as it always was", async () => {
        const port = await socketServer();
        for (const client of [OLD_CLIENT, undefined]) {
            const [, channelError] = await exchange(port, [authenticate(client), broadcast]);
            expect(channelError.channel).toBe("doc:1");
            expect(channelError.payload?.channel).toBe("doc:1");
        }
    });

    it("tells the realtime service which shape the socket reads", async () => {
        const realtime = { ...fakeSocketRealtime(), setClientWireShapes: jest.fn<(clientId: string, newShapes: boolean) => void>() };
        const port = await socketServer(realtime);
        await exchange(port, [authenticate(NEW_CLIENT)]);
        expect(realtime.setClientWireShapes).toHaveBeenCalledWith(expect.any(String), true);
    });
});

// ── the realtime service: error ────────────────────────────────────────────

describe("the realtime service's error frames", () => {
    function service(): RealtimeService {
        return new RealtimeService(recordingDb().db, new FixtureTableRegistry());
    }

    async function errorFrames(newShapes: boolean | undefined, message: Record<string, unknown>): Promise<Frame[]> {
        const realtime = service();
        const ws = fakeRealtimeSocket();
        realtime.addClient("c1", ws);
        if (newShapes !== undefined) realtime.setClientWireShapes("c1", newShapes);
        await realtime.handleClientMessage("c1", { type: String(message.type), payload: message.payload, subscriptionId: message.subscriptionId as string | undefined });
        await realtime.destroy();
        return ws.send.mock.calls
            .map((call) => JSON.parse(String(call[0])) as Frame)
            .filter((frame) => frame.type === "error");
    }

    const unknownType = { type: "nonsense", subscriptionId: "s1" };
    const strangerOnAChannel = { type: "presence_state", payload: { channel: "doc:42" } };

    it("an SDK of 0.43 or later: every one is the schema's frame, with a code", async () => {
        const [uncoded] = await errorFrames(true, unknownType);
        expect(schemaViolations(frameSchema, uncoded)).toEqual([]);
        expect(uncoded).toEqual({
            type: "error",
            subscriptionId: "s1",
            payload: { error: { message: "Unknown message type nonsense", code: "UNKNOWN_MESSAGE_TYPE" } }
        });

        const [channel] = await errorFrames(true, strangerOnAChannel);
        expect(schemaViolations(frameSchema, channel)).toEqual([]);
        expect(channel.channel).toBe("doc:42");
        expect(channel.payload?.channel).toBeUndefined();
    });

    it("any other socket: the frame it always got, which the schema does not describe", async () => {
        for (const newShapes of [false, undefined]) {
            const [uncoded] = await errorFrames(newShapes, unknownType);
            expect(uncoded).toEqual({
                type: "error",
                subscriptionId: "s1",
                payload: { error: "Unknown message type nonsense" },
                error: "Unknown message type nonsense"
            });
            expect(schemaViolations(frameSchema, uncoded)).not.toEqual([]);

            const [channel] = await errorFrames(newShapes, strangerOnAChannel);
            expect(channel.payload?.channel).toBe("doc:42");
        }
    });
});
