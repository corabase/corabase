/**
 * A database that did not answer while an instance started says nothing about
 * the roster table. The instance used to keep its presence to itself for as
 * long as it ran; it asks again, and then shares who is here.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { ChannelPresenceStore } from "../src/services/channel-presence";
import type { ChannelBus } from "../src/services/channel-bus";
import { RealtimeService } from "../src/services/realtimeService";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { FixtureTableRegistry } from "./helpers/tables";

const bus: ChannelBus = {
    kind: "test-transport", maxFrameBytes: 8000,
    start: async () => { /* nothing to start */ }, publish: async () => { /* nowhere to send */ }, stop: async () => { /* nothing to stop */ }
};
const settle = async () => { for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve)); };

describe("the shared roster of an instance whose database did not answer at start", () => {
    let pglite: PGlite;
    let service: RealtimeService;
    let refusal: Error | undefined;
    let asked = 0;

    beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask", "Date", "performance"] });
        pglite = new PGlite();
        await pglite.waitReady;
        const handle = drizzle(pglite);
        const execute = handle.execute.bind(handle);
        jest.spyOn(handle, "execute").mockImplementation((query) => {
            asked++;
            if (refusal) throw refusal;
            return execute(query);
        });
        service = new RealtimeService(handle, new FixtureTableRegistry());
        asked = 0;
    }, 60_000);

    afterEach(async () => {
        refusal = undefined;
        await service.destroy();
        jest.useRealTimers();
        await pglite.close();
    });

    /** `reader`, on this instance, asks who is in the channel. */
    const roster = async () => {
        const socket = fakeRealtimeSocket();
        service.addClient("reader", socket);
        await service.handleClientMessage("reader", { type: "join_channel", payload: { channel: "doc:1" } });
        await service.handleClientMessage("reader", { type: "presence_state", payload: { channel: "doc:1" } });
        await settle();
        return socket.send.mock.calls
            .map(([frame]) => JSON.parse(String(frame)) as { type: string; presences?: object })
            .filter(frame => frame.type === "presence_state").at(-1)?.presences;
    };
    const elsewhere = () => new ChannelPresenceStore(drizzle(pglite), "another-instance");

    it.each<[provision: boolean | undefined, name: string, error: Error]>([
        [undefined, "no connection free", new Error("timeout exceeded when trying to connect")],
        [false, "no connection free", new Error("timeout exceeded when trying to connect")],
        [undefined, "no answer in time", new Error("Query read timeout")],
        [false, "a connection failure", Object.assign(new Error("…"), { code: "08006" })],
        [false, "a pooler that is full", Object.assign(new Error("…"), { code: "XX000" })],
        [undefined, "a server restarting", Object.assign(new Error("…"), { code: "57P03" })]
    ])("is shared once the database answers (provision: %s, %s)", async (provision, _name, error) => {
        await elsewhere().ensureTables();
        await elsewhere().track("doc:1", "ada", { name: "Ada" });
        refusal = error;
        await service.configureChannelBus(bus, { provision });
        service.addClient("bob", fakeRealtimeSocket());
        await service.handleClientMessage("bob", { type: "presence_track", payload: { channel: "doc:1", state: { name: "Bob" } } });
        expect(await roster()).toEqual({ bob: { name: "Bob" } });

        await jest.advanceTimersByTimeAsync(5_000);
        await settle();
        refusal = undefined;
        await jest.advanceTimersByTimeAsync(5_000);
        await settle();

        expect(await roster()).toEqual({ ada: { name: "Ada" }, bob: { name: "Bob" } });
        // And the other instances see who was here before it.
        expect(await elsewhere().roster("doc:1")).toEqual({ ada: { name: "Ada" }, bob: { name: "Bob" } });
    });

    it("is not asked for again when the database said there is none", async () => {
        await service.configureChannelBus(bus, { provision: false });
        const before = asked;
        await jest.advanceTimersByTimeAsync(20_000);
        expect(asked).toBe(before);
    });

    it("is not asked for after the instance stopped", async () => {
        refusal = new Error("timeout exceeded when trying to connect");
        await service.configureChannelBus(bus);
        await service.destroy();
        const before = asked;
        await jest.advanceTimersByTimeAsync(20_000);
        expect(asked).toBe(before);
    });
});
