import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import type { ChannelHistoryEntry, ChannelMessage } from "@corabase/types";
import { CorabaseRealtimeChannel, type BroadcastEvent, type ChannelTransport } from "../src/realtime-channel";

/**
 * A hole in a retained channel's sequence is filled, not stepped over.
 *
 * Every retained message is numbered densely. The client kept a watermark and
 * dropped anything at or below it, so a message that reached it after a later
 * one — or never — was gone for good: a frame lost between instances, or two
 * instances on a bus that does not order, left collaborators' documents
 * silently diverged. A jump past `lastSeq + 1` now holds the message back and
 * asks the server for what lies between.
 *
 * A hole only means "missed" when the client's own messages leave none: the
 * server never echoes a broadcast to its sender. So it is checked only against
 * a server that agreed to `channel_seq`, which sends the sender a
 * `broadcast_ack` with the number its message took. Against any other server
 * the old behaviour stands.
 */

const CHANNEL = "doc:1";

function fakeTransport(optIns: string[], socketClientId?: string) {
    const sent: Record<string, unknown>[] = [];
    let reconnected: (() => void) | undefined;
    /** How a history request leaves: written, refused, or queued because the socket is down. */
    let historyRequests: "written" | "refused" | "queued" = "written";
    let channelHandler: ((m: ChannelMessage) => void) | undefined;
    const transport: ChannelTransport = {
        sendMessage: async (message) => {
            if (message.type === "channel_history" && historyRequests === "queued") return new Promise(() => undefined);
            sent.push(message);
            if (message.type === "channel_history" && historyRequests === "refused") throw new Error("socket closed");
            return undefined;
        },
        onChannelMessage: (_channel, handler) => {
            channelHandler = handler;
            return () => {
                channelHandler = undefined;
            };
        },
        onReconnect: (handler) => {
            reconnected = handler;
            return () => undefined;
        },
        hasServerOptIn: (name) => optIns.includes(name),
        socketClientId
    };
    return {
        transport,
        historyAsks: () => sent.filter((m) => m.type === "channel_history").map((m) => (m.payload as { sinceSeq: number }).sinceSeq),
        push: (message: ChannelMessage) => channelHandler?.(message),
        reconnect: async () => {
            reconnected?.();
            await settle();
        },
        historyRequestsAre: (how: typeof historyRequests) => { historyRequests = how; }
    };
}

/** Let a join or a reconnect send all of its frames. */
async function settle() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

const live = (seq: number, event = "op"): ChannelMessage => ({ type: "broadcast", channel: CHANNEL, event, payload: { seq }, seq });
const entry = (seq: number, senderId = "someone"): ChannelHistoryEntry => ({ seq, event: "op", payload: { seq }, senderId, at: "2026-10-13T00:00:00Z" });

describe("gaps on a retained channel", () => {
    let received: BroadcastEvent[];

    beforeEach(() => {
        jest.useFakeTimers();
        received = [];
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    async function joinedChannel(optIns: string[], socketClientId?: string) {
        const fake = fakeTransport(optIns, socketClientId);
        const channel = new CorabaseRealtimeChannel(CHANNEL, fake.transport);
        channel.onBroadcast((event) => received.push(event));
        await channel.join();
        return { fake, channel };
    }

    it("a message past a hole waits for the hole to be filled, and all arrive in order", async () => {
        const { fake } = await joinedChannel(["channel_seq"]);
        fake.push(live(1));
        fake.push(live(3));
        // 3 is held back, and what lies after 1 is asked for.
        expect(received.map((e) => e.seq)).toEqual([1]);
        expect(fake.historyAsks()).toEqual([1]);

        fake.push({ type: "channel_history", channel: CHANNEL, messages: [entry(2), entry(3)], retained: true, latestSeq: 3 });
        expect(received.map((e) => e.seq)).toEqual([1, 2, 3]);
        expect(received[1].replayed).toBe(true);
    });

    it("its own message, acknowledged, is not a hole", async () => {
        const { fake } = await joinedChannel(["channel_seq"], "me");
        fake.push(live(1));
        fake.push({ type: "broadcast_ack", channel: CHANNEL, seq: 2 });
        fake.push(live(3));
        expect(received.map((e) => e.seq)).toEqual([1, 3]);
        expect(fake.historyAsks()).toEqual([]);
    });

    it("an acknowledgement that overtakes a missed message fills the hole too, and its own message is not delivered back", async () => {
        const { fake } = await joinedChannel(["channel_seq"], "me");
        fake.push(live(1));
        fake.push({ type: "broadcast_ack", channel: CHANNEL, seq: 3 });
        expect(fake.historyAsks()).toEqual([1]);
        fake.push({ type: "channel_history", channel: CHANNEL, messages: [entry(2), entry(3, "me")], retained: true, latestSeq: 3 });
        expect(received.map((e) => e.seq)).toEqual([1, 2]);
        fake.push(live(4));
        expect(received.map((e) => e.seq)).toEqual([1, 2, 4]);
    });

    it("after a reconnect, its own message from the previous socket is not replayed back to it", async () => {
        // The ack for a broadcast sent just before the socket dropped was
        // lost; the catch-up on the new socket replays it from history under
        // the old socket's id, and the sender applied its own op twice.
        let socketId = "me-1";
        let reconnect: (() => void) | undefined;
        const sent: Record<string, unknown>[] = [];
        let handler: ((m: ChannelMessage) => void) | undefined;
        const transport: ChannelTransport = {
            sendMessage: async (message) => { sent.push(message); return undefined; },
            onChannelMessage: (_channel, h) => { handler = h; return () => { handler = undefined; }; },
            onReconnect: (h) => { reconnect = h; return () => undefined; },
            hasServerOptIn: (name) => name === "channel_seq",
            get socketClientId() { return socketId; }
        };
        const channel = new CorabaseRealtimeChannel(CHANNEL, transport);
        channel.onBroadcast((event) => received.push(event));
        await channel.join();
        handler?.(live(1));
        await channel.broadcast("op", { mine: true });

        socketId = "me-2";
        reconnect?.();
        await Promise.resolve();
        handler?.({ type: "broadcast_ack", channel: CHANNEL, seq: 4 });
        handler?.({ type: "channel_history", channel: CHANNEL, messages: [entry(2, "me-1"), entry(3), entry(4, "me-2")], retained: true, latestSeq: 4 });

        expect(received.map((e) => e.seq)).toEqual([1, 3]);
    });

    it("against a server that does not number the sender's messages, a jump is delivered as before", async () => {
        const { fake } = await joinedChannel([]);
        fake.push(live(1));
        fake.push(live(3));
        expect(received.map((e) => e.seq)).toEqual([1, 3]);
        expect(fake.historyAsks()).toEqual([]);
    });

    it("the first message a client sees is a position, not a hole", async () => {
        const { fake } = await joinedChannel(["channel_seq"]);
        fake.push(live(7));
        expect(received.map((e) => e.seq)).toEqual([7]);
        expect(fake.historyAsks()).toEqual([]);
    });

    /**
     * Held-back messages were released after ten seconds whatever they had
     * been waiting for: the watermark moved over the missing ones, nobody was
     * told, and the late answer was then dropped as already seen.
     */
    describe("a catch-up that is not answered in time", () => {
        const answer = (seqs: number[], latestSeq: number): ChannelMessage =>
            ({ type: "channel_history", channel: CHANNEL, messages: seqs.map((seq) => entry(seq)), retained: true, latestSeq });

        /** A member that has 1–5, was away for 6–8, and hears 9 live before its catch-up is answered. */
        async function behindByThree(optIns = ["channel_seq"], history = true) {
            const fake = fakeTransport(optIns);
            const channel = new CorabaseRealtimeChannel(CHANNEL, fake.transport, { history });
            const gaps: unknown[] = [];
            channel.onBroadcast((event) => received.push(event));
            channel.onError((error) => gaps.push([error.code, error.details]));
            await channel.join();
            await settle();
            fake.push(answer([1, 2, 3, 4, 5], 5));
            await fake.reconnect();
            fake.push(live(9));
            return { fake, channel, gaps };
        }
        const seqs = () => received.map((e) => e.seq);

        it("is asked for again, and the late answer is delivered in order, once", async () => {
            const { fake, gaps } = await behindByThree();
            await jest.advanceTimersByTimeAsync(10_500);
            expect(seqs()).toEqual([1, 2, 3, 4, 5]);

            fake.push(answer([6, 7, 8, 9], 9));
            fake.push(live(10));
            fake.push(answer([6, 7, 8, 9], 9));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
            expect(gaps).toEqual([]);
            expect(fake.historyAsks()).toEqual([0, 5, 5]);
        });

        it("says what is missing when no answer comes, and delivers nothing twice after it", async () => {
            const { fake, gaps } = await behindByThree();
            await jest.advanceTimersByTimeAsync(20_500);
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 9]);
            expect(gaps).toEqual([["CHANNEL_HISTORY_GAP", { from: 6, to: 8 }]]);

            fake.push(answer([6, 7, 8, 9], 9));
            fake.push(live(10));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 9, 10]);
        });

        it("says so on a first join too: the replay it asked for never came", async () => {
            const fake = fakeTransport(["channel_seq"]);
            const channel = new CorabaseRealtimeChannel(CHANNEL, fake.transport, { history: true });
            const gaps: unknown[] = [];
            channel.onBroadcast((event) => received.push(event));
            channel.onError((error) => gaps.push(error.details));
            await channel.join();
            await settle();
            fake.push(live(4));
            await jest.advanceTimersByTimeAsync(20_500);
            expect(seqs()).toEqual([4]);
            expect(gaps).toEqual([{ from: 1, to: 3 }]);
        });

        it("asks once more when a message arrives after it gave up with nothing held back", async () => {
            const fake = fakeTransport(["channel_seq"]);
            const channel = new CorabaseRealtimeChannel(CHANNEL, fake.transport, { history: true });
            channel.onBroadcast((event) => received.push(event));
            await channel.join();
            await settle();
            await jest.advanceTimersByTimeAsync(20_500);
            fake.push(live(4));
            expect(seqs()).toEqual([]);
            fake.push(answer([1, 2, 3, 4], 4));
            expect(seqs()).toEqual([1, 2, 3, 4]);
        });

        it("releases messages that follow without a break at once: nothing is missing", async () => {
            const { fake, gaps } = await behindByThree();
            fake.push(answer([6, 7, 8, 9], 9));
            await fake.reconnect();
            fake.push(live(10));
            await jest.advanceTimersByTimeAsync(10_500);
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
            expect(gaps).toEqual([]);
        });

        it("a request the socket would not take steps over nothing either: the reconnect asks", async () => {
            const { fake, gaps } = await behindByThree();
            fake.historyRequestsAre("refused");
            await fake.reconnect();
            expect(seqs()).toEqual([1, 2, 3, 4, 5]);

            fake.historyRequestsAre("written");
            await fake.reconnect();
            fake.push(answer([6, 7, 8, 9], 9));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
            expect(gaps).toEqual([]);
        });

        it("waits out an outage: a request still queued was not refused an answer", async () => {
            const { fake, gaps } = await behindByThree();
            fake.historyRequestsAre("queued");
            await jest.advanceTimersByTimeAsync(40_000);
            expect(seqs()).toEqual([1, 2, 3, 4, 5]);
            expect(gaps).toEqual([]);

            fake.historyRequestsAre("written");
            await fake.reconnect();
            fake.push(answer([6, 7, 8, 9], 9));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

            fake.historyRequestsAre("queued");
            await fake.reconnect();
            fake.push(live(12));
            await jest.advanceTimersByTimeAsync(61_000);
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12]);
            expect(gaps).toEqual([["CHANNEL_HISTORY_GAP", { from: 10, to: 11 }]]);
        });

        it("a message lost while the catch-up ran is asked for, not stepped over", async () => {
            const { fake, gaps } = await behindByThree();
            fake.push(live(11));
            fake.push(answer([6, 7, 8], 8));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
            expect(fake.historyAsks()).toEqual([0, 5, 9]);
            fake.push(answer([10, 11], 11));
            expect(seqs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
            expect(gaps).toEqual([]);
        });

        it("a first join whose history was all pruned misses nothing", async () => {
            const fake = fakeTransport(["channel_seq"]);
            const channel = new CorabaseRealtimeChannel(CHANNEL, fake.transport, { history: true });
            const gaps: unknown[] = [];
            channel.onBroadcast((event) => received.push(event));
            channel.onError((error) => gaps.push(error.details));
            await channel.join();
            await settle();
            fake.push(live(9));
            fake.push(answer([], 8));
            expect(seqs()).toEqual([9]);
            expect(gaps).toEqual([]);
            expect(fake.historyAsks()).toEqual([0]);
        });
    });
});
