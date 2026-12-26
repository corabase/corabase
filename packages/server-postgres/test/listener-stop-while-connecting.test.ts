import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";

/**
 * A listener stopped while it is connecting keeps no connection.
 *
 * `stop()` closed the connection the listener had, and one still being opened
 * was not that yet. It finished opening afterwards, was adopted by a listener
 * that had been stopped, and stayed: a `LISTEN` session, or a replication
 * stream holding a slot and the WAL behind it, that nothing would ever close.
 * A shutdown during an outage, when the listener is dialling every few
 * seconds, is when that happens.
 */

interface StandIn {
    handlers: Record<string, (arg?: unknown) => void>;
    ended: boolean;
    /** Let `connect()` succeed. */
    connected: () => void;
    /** Let the oldest query still waiting succeed. */
    answer: () => void;
}
const clients: StandIn[] = [];
/** Which step a new client waits in until the test lets it go on. */
let mockHold: "connect" | "query" | undefined;

jest.mock("pg", () => ({
    ...jest.requireActual<typeof import("pg")>("pg"),
    Client: jest.fn().mockImplementation(() => {
        const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
        const step = (held: boolean) => held
            ? new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }); })
            : Promise.resolve();
        const client: StandIn = {
            handlers: {},
            ended: false,
            connected: () => waiting.shift()?.resolve(),
            answer: () => waiting.shift()?.resolve()
        };
        let connecting = false;
        clients.push(client);
        return {
            on: (event: string, handler: (arg?: unknown) => void) => { client.handlers[event] = handler; },
            connect: () => {
                connecting = true;
                return step(mockHold === "connect").then(() => { connecting = false; });
            },
            query: (query: unknown) => {
                // The replication stream is started by handing `pg` an object.
                if (typeof query === "object" && query !== null && "submit" in query && typeof query.submit === "function") {
                    query.submit({ once: (_event: string, started: () => void) => started(), query: () => undefined, stream: { write: () => true } });
                    return undefined;
                }
                return step(mockHold === "query").then(() => ({ rows: [] }));
            },
            // As pg does: a query waiting on an ended connection fails, and a
            // `connect()` still waiting is never answered at all.
            end: async () => {
                client.ended = true;
                if (!connecting) for (const { reject } of waiting.splice(0)) reject(new Error("Connection terminated"));
            }
        };
    })
}));

import { WalCdcListener } from "../src/services/cdc/WalCdcListener";
import { PgNotifyListener } from "../src/services/pg-notify-listener";
import { RealtimeService } from "../src/services/realtimeService";
import { recordingDb } from "./helpers/spg-c-db";
import { FixtureTableRegistry } from "./helpers/tables";

async function flush() {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

let onReconnect: jest.Mock<() => void>;
const listeners = {
    PgNotifyListener: () => new PgNotifyListener({
        connectionString: "postgres://localhost/db",
        channel: "cora_test",
        onPayload: () => undefined,
        logLabel: "[TEST]",
        reconnectDelayMs: 1000,
        onReconnect
    }),
    WalCdcListener: () => new WalCdcListener({
        connectionString: "postgres://localhost/db",
        publication: "cora_test",
        onEvents: () => undefined,
        identityColumns: () => undefined,
        reconnectDelayMs: 1000,
        onReconnect
    })
};

const open = () => clients.filter(client => !client.ended).length;

beforeEach(() => {
    jest.useFakeTimers();
    clients.length = 0;
    mockHold = undefined;
    onReconnect = jest.fn<() => void>();
});
afterEach(() => {
    jest.useRealTimers();
});

describe.each(["PgNotifyListener", "WalCdcListener"] as const)("%s", (kind) => {
    it.each(["connect", "query"] as const)("stopped during a reconnect's %s, closes that connection", async (step) => {
        const listener = listeners[kind]();
        await listener.start();
        mockHold = step;
        clients[0].handlers.end();
        await jest.advanceTimersByTimeAsync(1000);
        expect(clients).toHaveLength(2);

        await listener.stop();
        clients[1].connected();
        mockHold = undefined;
        await flush();

        expect(open()).toBe(0);
        expect(listener.connected).toBe(false);
        expect(onReconnect).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(5000);
        expect(clients).toHaveLength(2);
    });

    it("stopped and started again while connecting, keeps the new connection alone", async () => {
        const listener = listeners[kind]();
        mockHold = "connect";
        const first = listener.start();
        await flush();
        await listener.stop();
        mockHold = undefined;
        await listener.start();
        clients[0].connected();
        await first;
        await flush();

        expect(clients.map(client => client.ended)).toEqual([true, false]);
        expect(listener.connected).toBe(true);
        await listener.stop();
        expect(open()).toBe(0);
    });
});

it("change capture stopped while it was starting stays off", async () => {
    const service = new RealtimeService(recordingDb().db, new FixtureTableRegistry());
    // The database's own client is one of these too.
    clients.length = 0;
    mockHold = "connect";
    const starting = service.enableCdc("postgres://localhost/db");
    await flush();
    await service.stopCdc();
    clients[0].connected();
    await starting;
    expect(Reflect.get(service, "cdcActive")).toBe(false);
    expect(Reflect.get(service, "cdcListener")).toBeUndefined();
    expect(open()).toBe(0);
});
