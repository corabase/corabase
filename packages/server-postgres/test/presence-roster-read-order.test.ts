/**
 * A roster is read from the shared table while people come and go. What a
 * member ends up seeing is who is there, whatever landed first: an older
 * roster does not undo a join it was told of, nor bring back who has left.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import type { ChannelBus, ChannelBusFrame, ChannelBusHandler } from "../src/services/channel-bus/ChannelBus";
import { RealtimeService } from "../src/services/realtimeService";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { FixtureTableRegistry } from "./helpers/tables";

const CHANNEL = "doc:1";
const READ = "SELECT client_id";
const WRITE = "INSERT INTO cora.channel_presence";
const REMOVAL = "DELETE FROM cora.channel_presence";

const settle = async () => { for (let i = 0; i < 100; i++) await new Promise(resolve => setImmediate(resolve)); };

/** Hands each frame to the other instances on the same wire, never to its own. */
class WireBus implements ChannelBus {
    readonly kind = "test-transport";
    maxFrameBytes = 8000;
    private handler?: ChannelBusHandler;
    constructor(private readonly wire: Set<WireBus>, readonly publishesOnDemand: boolean) {}
    async start(handler: ChannelBusHandler) { this.handler = handler; this.wire.add(this); }
    async publish(frame: ChannelBusFrame) {
        for (const other of this.wire) if (other !== this) setImmediate(() => { void other.handler?.(frame); });
    }
    async stop() { this.wire.delete(this); }
}

describe("a roster read while people come and go", () => {
    let pglite: PGlite;
    let wire: Set<WireBus>;
    const services: RealtimeService[] = [];
    /** Statements holding this text wait: before they run, or with their answer in hand. */
    let held: { text: string; when: "before" | "after"; until: Promise<void> } | undefined;

    beforeEach(async () => {
        held = undefined;
        wire = new Set();
        pglite = new PGlite();
        await pglite.waitReady;
    }, 60_000);

    afterEach(async () => {
        jest.restoreAllMocks();
        for (const service of services.splice(0)) await service.destroy();
        await pglite.close();
    });

    async function instance(onDemand = false): Promise<RealtimeService> {
        const handle = drizzle(pglite);
        const execute = handle.execute.bind(handle);
        const run = async (query: Parameters<typeof execute>[0]) => {
            const text = typeof query === "string" ? query : new PgDialect().sqlToQuery(query.getSQL()).sql;
            const hold = held && text.includes(held.text) ? held : undefined;
            if (hold?.when === "before") await hold.until;
            const answer = await execute(query);
            if (hold?.when === "after") await hold.until;
            return answer;
        };
        handle.execute = run as typeof handle.execute;
        const service = new RealtimeService(handle, new FixtureTableRegistry());
        services.push(service);
        await service.configureChannelBus(new WireBus(wire, onDemand));
        await settle();
        return service;
    }

    function hold(text: string, when: "before" | "after"): () => Promise<void> {
        let open: () => void = () => undefined;
        held = { text, when, until: new Promise<void>(resolve => { open = resolve; }) };
        return async () => { held = undefined; open(); await settle(); };
    }

    /** Someone in the room, who keeps the roster as the client does. */
    function person(service: RealtimeService, name: string) {
        const socket = fakeRealtimeSocket();
        const send = (type: string, extra: object = {}) => service.handleClientMessage(name, { type, payload: { channel: CHANNEL, ...extra } });
        service.addClient(name, socket);
        return {
            join: async () => { await send("join_channel"); await send("presence_state"); },
            track: () => send("presence_track", { state: { name } }),
            leave: () => send("leave_channel"),
            disconnect: () => service.removeClient(name),
            sees: () => {
                let roster: Record<string, unknown> = {};
                for (const [sent] of socket.send.mock.calls) {
                    const frame = JSON.parse(String(sent)) as { type: string; presences?: object; joins?: object; leaves?: object };
                    if (frame.type === "presence_state") roster = { ...frame.presences };
                    if (frame.type !== "presence_diff") continue;
                    Object.assign(roster, frame.joins);
                    for (const id of Object.keys(frame.leaves ?? {})) delete roster[id];
                }
                return Object.keys(roster).sort();
            }
        };
    }

    describe.each([["on one instance", false], ["on two instances", true]])("%s", (_where, apart) => {
        let ada: ReturnType<typeof person>;
        let bob: ReturnType<typeof person>;
        beforeEach(async () => {
            const here = await instance();
            ada = person(here, "ada");
            bob = person(apart ? await instance() : here, "bob");
        });

        it("keeps who came during the read", async () => {
            const release = hold(READ, "after");
            await ada.join();
            await ada.track();
            await settle();
            await bob.join();
            await bob.track();
            await settle();
            await release();
            expect(ada.sees()).toEqual(["ada", "bob"]);
            expect(bob.sees()).toEqual(["ada", "bob"]);
        });

        it.each(["leave", "disconnect"] as const)("does not bring back who was gone during the read (%s)", async (how) => {
            await bob.join();
            await bob.track();
            await settle();
            const release = hold(READ, "after");
            await ada.join();
            await settle();
            await bob[how]();
            await settle();
            await release();
            expect(ada.sees()).toEqual([]);
        });

        it("shows who is still being written to the table", async () => {
            const release = hold(WRITE, "before");
            await bob.join();
            await bob.track();
            await settle();
            await ada.join();
            await settle();
            await release();
            expect(ada.sees()).toEqual(["bob"]);
        });

        it.each(["leave", "disconnect"] as const)("does not keep who is still being removed from the table (%s)", async (how) => {
            await bob.join();
            await bob.track();
            await settle();
            const release = hold(REMOVAL, "before");
            const gone = bob[how]();
            await settle();
            await ada.join();
            await settle();
            await release();
            await gone;
            await settle();
            expect(ada.sees()).toEqual([]);
        });
    });

    it("answers two who ask at once, each with who came meanwhile", async () => {
        const here = await instance();
        const [ada, cyd, bob] = ["ada", "cyd", "bob"].map(name => person(here, name));
        const release = hold(READ, "after");
        await ada.join();
        await cyd.join();
        await settle();
        await bob.join();
        await bob.track();
        await settle();
        await release();
        expect(ada.sees()).toEqual(["bob"]);
        expect(cyd.sees()).toEqual(["bob"]);
    });

    it("tells the others who left with an instance that stops", async () => {
        const [here, there] = [await instance(), await instance()];
        const ada = person(here, "ada"), bob = person(there, "bob");
        await ada.join();
        await bob.join();
        await bob.track();
        await settle();
        expect(ada.sees()).toEqual(["bob"]);
        await there.destroy();
        await settle();
        expect(ada.sees()).toEqual([]);
    });

    it.each(["track", "leave"] as const)("hears of a change made before its instance was known to serve the room (%s)", async (change) => {
        const [here, there] = [await instance(true), await instance(true)];
        // Past the first minute, in which everything is published.
        const now = Date.now();
        jest.spyOn(Date, "now").mockReturnValue(now + 61_000);
        for (const service of [here, there]) person(service, "warm-up");
        const ada = person(here, "ada"), bob = person(there, "bob");
        await bob.join();
        if (change === "leave") await bob.track();
        await settle();
        // Bob's change is not in the roster ada reads, and what ada's instance
        // says of the room is on its way.
        const publish = WireBus.prototype.publish;
        const late: (() => void)[] = [];
        jest.spyOn(WireBus.prototype, "publish").mockImplementation(async function (this: WireBus, frame) {
            if (frame.kind === "channels") late.push(() => void publish.call(this, frame));
            else await publish.call(this, frame);
        });
        const release = hold(READ, "after");
        await ada.join();
        await settle();
        await bob[change]();
        await settle();
        for (const send of late) send();
        await settle();
        await release();
        expect(ada.sees()).toEqual(change === "track" ? ["bob"] : []);
    });

    it("keeps what nobody was told for no longer than an instance takes to say it serves the room", async () => {
        const here = await instance(true);
        const now = Date.now();
        const clock = jest.spyOn(Date, "now");
        for (let n = 0; n < 40; n++) {
            clock.mockReturnValue(now + 61_000 + n * 1_000);
            const guest = person(here, `guest-${n}`);
            await guest.join();
            await guest.track();
            await guest.leave();
            await settle();
        }
        const kept: unknown = Reflect.get(here, "unpublishedPresence");
        expect(kept instanceof Map && kept.size).toBeLessThanOrEqual(11);
    });
});
