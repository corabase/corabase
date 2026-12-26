/**
 * A database that did not answer while an instance started says nothing about
 * the tables of the retained channels. Where they were still to be made, every
 * broadcast on such a channel failed for as long as the instance ran.
 */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { RealtimeService } from "../src/services/realtimeService";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { FixtureTableRegistry } from "./helpers/tables";

const settle = async () => { for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve)); };
const coded = (code: string) => Object.assign(new Error("…"), { code });
const RULES = [{ match: "doc:*", limit: 10 }];

let pglite: PGlite;
let service: RealtimeService;
/** What a statement is refused with; `undefined` lets it through. */
let refuse: (statement: string) => Error | undefined;
let asked: number;

beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask", "Date", "performance"] });
    pglite = new PGlite();
    await pglite.waitReady;
    const query = pglite.query.bind(pglite);
    refuse = () => undefined;
    asked = 0;
    jest.spyOn(pglite, "query").mockImplementation((statement, ...rest) => {
        asked++;
        const refusal = refuse(statement);
        return refusal ? Promise.reject(refusal) : query(statement, ...rest);
    });
    service = new RealtimeService(drizzle(pglite), new FixtureTableRegistry());
}, 60_000);

afterEach(async () => {
    refuse = () => undefined;
    await service.destroy();
    jest.useRealTimers();
    await pglite.close();
});

const later = async () => { await jest.advanceTimersByTimeAsync(5_000); await settle(); };
/** What the sender is told of a broadcast on a retained channel. */
const broadcast = async () => {
    const socket = fakeRealtimeSocket();
    service.addClient("ada", socket);
    await service.handleClientMessage("ada", { type: "join_channel", payload: { channel: "doc:1" } });
    await service.handleClientMessage("ada", { type: "broadcast", payload: { channel: "doc:1", event: "edit", payload: 1 } });
    await settle();
    await service.handleClientMessage("ada", { type: "channel_history", payload: { channel: "doc:1", sinceSeq: 0 } });
    await settle();
    return JSON.stringify(socket.send.mock.calls.map(([frame]) => frame));
};

it.each<[name: string, refusal: (statement: string) => Error | undefined]>([
    ["no connection free", () => new Error("timeout exceeded when trying to connect")],
    ["a statement timeout", () => coded("57014")],
    ["a pooler that is full", () => coded("XX000")],
    ["a lock on the way to the last step", statement => /REVOKE/.test(statement) ? coded("55P03") : undefined]
])("makes the tables once the database answers: %s", async (_name, refusal) => {
    refuse = refusal;
    await service.configureChannelHistory(RULES);
    await later();
    refuse = () => undefined;
    const before = asked;
    await later();
    expect(asked).toBeGreaterThan(before);
    const heard = await broadcast();
    expect(heard).not.toContain("CHANNEL_HISTORY_WRITE_FAILED");
    expect(heard).toContain("edit");

    // Made: it is not asked for again.
    const done = asked;
    await later();
    expect(asked).toBe(done);
});

it.each<[name: string, set: () => Promise<void>]>([
    ["was told there is no making them", async () => { refuse = () => coded("42501"); await service.configureChannelHistory(RULES); }],
    ["stopped", async () => { refuse = () => coded("57014"); await service.configureChannelHistory(RULES); await service.destroy(); }],
    ["was configured to keep nothing", async () => { refuse = () => coded("57014"); await service.configureChannelHistory(RULES); await service.configureChannelHistory([]); }]
])("does not ask again when it %s", async (_name, set) => {
    await set();
    const before = asked;
    await later();
    await later();
    expect(asked).toBe(before);
});
