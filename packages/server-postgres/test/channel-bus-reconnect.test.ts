import { describe, it, expect, jest, beforeAll, beforeEach, afterAll, afterEach } from "@jest/globals";

/**
 * Channels catch up when their bus connection comes back.
 *
 * The bus is a `LISTEN` connection, and Postgres keeps no notification for a
 * session that is not listening. When that connection dropped it was dialled
 * again within seconds, and whatever was sent in between was gone: a retained
 * message reached everyone except the members on that instance, who learned of
 * it only from the next one, if there was one; and a person who had left stayed
 * in the roster of everybody there. The row and change-capture listeners
 * already resynced on a reconnect; the bus did not say it had had one.
 *
 * Two services on one real database, with real notifications between them.
 */

/** Each `LISTEN` connection made so far: `drop()` ends it the way the server does. */
const listeners: Array<{ drop: () => Promise<void> }> = [];
let mockDatabase: import("@electric-sql/pglite").PGlite;

jest.mock("pg", () => {
    const actual = jest.requireActual<typeof import("pg")>("pg");
    class ListenClient {
        private readonly handlers = new Map<string, (arg?: unknown) => void>();
        private readonly held: Array<() => Promise<void>> = [];
        constructor() {
            listeners.push({
                drop: async () => {
                    await this.end();
                    this.handlers.get("end")?.();
                }
            });
        }
        on(event: string, handler: (arg?: unknown) => void) { this.handlers.set(event, handler); }
        async connect() { /* the database is in this process */ }
        async query(statement: string) {
            const channel = /^LISTEN (\w+)$/.exec(statement)?.[1];
            if (channel) this.held.push(await mockDatabase.listen(channel, payload => this.handlers.get("notification")?.({ channel, payload })));
        }
        async end() { for (const release of this.held.splice(0)) await release(); }
    }
    return { ...actual, __esModule: true, default: actual, Client: ListenClient };
});

import { PGlite } from "@electric-sql/pglite";
import { PostgresChannelBus } from "../src/services/channel-bus/PostgresChannelBus";
import { RealtimeService } from "../src/services/realtimeService";
import { FixtureTableRegistry } from "./helpers/tables";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

type Frame = { type: string; channel?: string; event?: string; seq?: number; presences?: object; joins?: object; leaves?: object };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Until `check` holds; its last answer either way, for the assertion to print. */
async function eventually<T>(read: () => T, check: (value: T) => boolean, ms = 6000): Promise<T> {
    for (const until = Date.now() + ms; Date.now() < until && !check(read());) await sleep(20);
    return read();
}

let here: RealtimeService;
let there: RealtimeService;
/** The connection `here` listens on first. */
let hereListens: { drop: () => Promise<void> };

async function instance(): Promise<RealtimeService> {
    const orm = pgliteNodePg(mockDatabase);
    const service = new RealtimeService(orm, new FixtureTableRegistry());
    await service.configureChannelHistory([{ match: "doc", limit: 1000 }]);
    await service.configureChannelBus(new PostgresChannelBus(orm, "postgres://stand/db"));
    return service;
}

/** A member of `channel` on `service`, and the frames it has been sent. */
async function member(service: RealtimeService, id: string, channel: string, state?: Record<string, unknown>) {
    const frames: Frame[] = [];
    const ws = fakeRealtimeSocket();
    ws.send.mockImplementation((data: unknown) => { frames.push(JSON.parse(String(data)) as Frame); });
    service.addClient(id, ws);
    service.joinChannel(id, channel);
    if (state) service.trackPresence(id, channel, state);
    return {
        frames,
        heard: () => frames.filter(f => f.type === "broadcast").map(f => `${f.seq ?? "-"}:${f.event}`),
        /** The roster as the SDK keeps it from these frames. */
        roster: () => {
            const known = new Set<string>();
            for (const frame of frames) {
                if (frame.type === "presence_state") {
                    known.clear();
                    for (const who of Object.keys(frame.presences ?? {})) known.add(who);
                } else if (frame.type === "presence_diff") {
                    for (const who of Object.keys(frame.joins ?? {})) known.add(who);
                    for (const who of Object.keys(frame.leaves ?? {})) known.delete(who);
                }
            }
            return [...known].sort();
        }
    };
}

beforeAll(async () => {
    mockDatabase = new PGlite();
    await mockDatabase.waitReady;
});
afterAll(async () => {
    await mockDatabase.close();
});

beforeEach(async () => {
    here = await instance();
    hereListens = listeners[listeners.length - 1];
    there = await instance();
    await mockDatabase.exec("TRUNCATE cora.channel_messages, cora.channel_cursors, cora.channel_presence");
});
afterEach(async () => {
    await here.destroy();
    await there.destroy();
});

describe("a channel bus whose connection dropped and came back", () => {
    it("delivers the retained messages it missed, once each and in order", async () => {
        const reader = await member(here, "reader", "doc");
        await member(there, "writer", "doc");
        there.broadcastToChannel("writer", "doc", "one", {});
        await eventually(reader.heard, heard => heard.length === 1);

        await hereListens.drop();
        there.broadcastToChannel("writer", "doc", "two", {});
        there.broadcastToChannel("writer", "doc", "three", {});
        await sleep(200);
        expect(reader.heard()).toEqual(["1:one"]);

        await eventually(reader.heard, heard => heard.length === 3);
        there.broadcastToChannel("writer", "doc", "four", {});
        await eventually(reader.heard, heard => heard.length === 4);
        await sleep(100);
        expect(reader.heard()).toEqual(["1:one", "2:two", "3:three", "4:four"]);
    }, 20_000);

    it("delivers a first message it missed, and none from before the member joined", async () => {
        await member(there, "writer", "doc");
        there.broadcastToChannel("writer", "doc", "before", {});
        await sleep(100);
        const reader = await member(here, "reader", "doc");
        await sleep(100);

        await hereListens.drop();
        there.broadcastToChannel("writer", "doc", "missed", {});
        await eventually(reader.heard, heard => heard.length === 1);
        expect(reader.heard()).toEqual(["2:missed"]);
    }, 20_000);

    it("replays more than one page of them", async () => {
        const reader = await member(here, "reader", "doc");
        await member(there, "writer", "doc");
        await sleep(100);
        await hereListens.drop();
        for (let i = 1; i <= 450; i++) there.broadcastToChannel("writer", "doc", `m${i}`, {});
        await eventually(reader.heard, heard => heard.length === 450, 12_000);
        expect(reader.heard()).toEqual(Array.from({ length: 450 }, (_, i) => `${i + 1}:m${i + 1}`));
    }, 30_000);

    it("takes who left out of the roster, and puts who came in", async () => {
        const watcher = await member(here, "watcher", "room", { name: "w" });
        await member(there, "leaver", "room", { name: "l" });
        await eventually(watcher.roster, roster => roster.length === 2);
        expect(watcher.roster()).toEqual(["leaver", "watcher"]);

        await hereListens.drop();
        there.leaveChannel("leaver", "room");
        await member(there, "comer", "room", { name: "c" });
        await eventually(watcher.roster, roster => roster.includes("comer"));
        expect(watcher.roster()).toEqual(["comer", "watcher"]);
    }, 20_000);

    it("still sends to the others while it cannot hear them, however long that lasts", async () => {
        await member(here, "speaker", "chat");
        const listener = await member(there, "listener", "chat");
        await sleep(100);
        await hereListens.drop();
        // Every peer has gone unheard for longer than it takes to be given up on.
        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockImplementation(() => now + 120_000);
        try {
            here.broadcastToChannel("speaker", "chat", "hello", {});
        } finally {
            clock.mockRestore();
        }
        await eventually(listener.heard, heard => heard.length === 1, 1000);
        expect(listener.heard()).toEqual(["-:hello"]);
    }, 20_000);
});
