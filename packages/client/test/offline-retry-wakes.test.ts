/**
 * A queued write always has something that will send it. Only the retry timer,
 * the `online` event, a sign-in and `sync()` ever did, and each of these cases
 * left the queue with none of them: the client was online, showed "1 unsaved",
 * and stayed that way until a reload.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { busy, connectTabs, offlineWorld, type OfflineWorld } from "./support/offline-world";
import type { OfflineManager } from "../src/offline";
import { MemoryOfflineStore, type PendingMutation } from "../src/offline-store";

const MINUTE = 60_000;

describe("a queued write while the client is online", () => {
    let world: OfflineWorld;
    let open: OfflineManager[];

    beforeEach(() => {
        jest.useFakeTimers();
        world = offlineWorld();
        for (const id of ["1", "2"]) world.rows("posts").set(id, { id, title: "old" });
        open = [];
    });
    afterEach(() => {
        for (const offline of open) offline.dispose();
        jest.useRealTimers();
    });
    const tab = (config = {}) => {
        const opened = world.tab(config);
        open.push(opened.offline);
        return { offline: opened.offline, posts: opened.table("posts") };
    };
    const deferred = () => {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => { resolve = done; });
        return { promise, resolve };
    };

    it("is sent after a read that was in flight when its connection dropped", async () => {
        const { offline, posts } = tab();
        await posts.find();
        const slow = deferred();
        world.state.gate = (r) => r.op === "find" ? slow.promise : undefined;
        const read = posts.find();
        await jest.advanceTimersByTimeAsync(0);
        world.state.online = false;
        await posts.update("1", { title: "new" });

        world.state.online = true;
        slow.resolve();
        await read;
        await jest.advanceTimersByTimeAsync(MINUTE);

        expect(offline.api.status().pending).toBe(0);
        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
    });

    it("is retried after a 429 however many reads get through meanwhile", async () => {
        const { offline, posts } = tab();
        await posts.find();
        world.state.online = false;
        await posts.update("1", { title: "new" });
        await posts.update("2", { title: "new" });
        world.state.online = true;
        let limited = false;
        world.state.fault = (r) => {
            if (r.op !== "update" || r.id !== "2" || limited) return undefined;
            limited = true;
            return busy();
        };
        await offline.api.sync();
        expect(offline.api.status()).toMatchObject({ online: true, pending: 1 });

        await posts.find();
        await jest.advanceTimersByTimeAsync(MINUTE);

        expect(offline.api.status().pending).toBe(0);
        expect(world.rows("posts").get("2")).toMatchObject({ title: "new" });
    });

    it("keeps its backoff through those reads, so a busy server is not asked every second", async () => {
        const { offline, posts } = tab({ maxRetries: 50 });
        await posts.find();
        world.state.online = false;
        await posts.update("1", { title: "new" });
        world.state.online = true;
        world.state.fault = (r) => r.op === "update" ? busy() : undefined;
        await offline.api.sync();
        const before = world.writes().length;

        // 1 s, doubling: five, or four when the waits come out long.
        for (let i = 0; i < 60; i++) {
            await posts.find();
            await jest.advanceTimersByTimeAsync(1_000);
        }

        expect(world.writes().length - before).toBeLessThan(6);
    });

    it("is sent when it reached the queue just after the drain that made it wait had ended", async () => {
        const saved = deferred();
        class SlowStore extends MemoryOfflineStore {
            override async enqueue(key: string, mutation: PendingMutation) {
                if (mutation.data && "title" in mutation.data && mutation.data.title === "second") await saved.promise;
                return super.enqueue(key, mutation);
            }
        }
        const { offline, posts } = tab({ store: new SlowStore() });
        await posts.find();
        world.state.online = false;
        await posts.update("1", { title: "first" });
        world.state.online = true;
        const answered = deferred();
        world.state.gate = (r) => r.op === "update" ? answered.promise : undefined;
        const drain = offline.api.sync();
        await jest.advanceTimersByTimeAsync(0);

        // Its row has a write on the wire, so it queues, online or not.
        const second = posts.update("1", { title: "second" });
        await jest.advanceTimersByTimeAsync(0);
        answered.resolve();
        await jest.advanceTimersByTimeAsync(0);
        saved.resolve();
        await Promise.all([drain, second]);
        await jest.advanceTimersByTimeAsync(MINUTE);

        expect(offline.api.status().pending).toBe(0);
        expect(world.rows("posts").get("1")).toMatchObject({ title: "second" });
    });

    it("is not sent by a read with automatic retries off", async () => {
        const { offline, posts } = tab({ syncIntervalMs: 0 });
        await posts.find();
        world.state.online = false;
        await posts.update("1", { title: "new" });
        world.state.online = true;
        await posts.find();
        await jest.advanceTimersByTimeAsync(MINUTE);
        expect(offline.api.status().pending).toBe(1);
        await offline.api.sync();
        expect(offline.api.status().pending).toBe(0);
    });

    it("is sent for the user who signs in while the previous user's queue is replaying", async () => {
        const store = new MemoryOfflineStore();
        const { offline, posts } = tab({ store, syncIntervalMs: 0 });
        offline.setScope("bob");
        await posts.find();
        world.state.online = false;
        await posts.update("2", { title: "bob's" });
        offline.setScope("alice");
        await posts.update("1", { title: "alice's" });
        await jest.advanceTimersByTimeAsync(MINUTE);
        world.state.online = true;
        const answered = deferred();
        world.state.gate = (r) => r.id === "1" ? answered.promise : undefined;
        const drain = offline.api.sync();
        await jest.advanceTimersByTimeAsync(0);

        offline.setScope("bob");
        answered.resolve();
        await drain;
        await jest.advanceTimersByTimeAsync(0);

        expect(await store.listQueue("")).toEqual([]);
        expect(world.rows("posts").get("2")).toMatchObject({ title: "bob's" });
    });

    it("is sent by the tab left open when the one it was made in is closed", async () => {
        const disconnect = connectTabs();
        try {
            const store = new MemoryOfflineStore();
            const closing = tab({ store, crossTab: true });
            const staying = tab({ store, crossTab: true });
            await closing.posts.find();
            await staying.posts.find();
            world.state.online = false;
            await closing.posts.update("1", { title: "new" });
            world.state.online = true;
            closing.offline.dispose();

            // The message arrives, and then nothing else does.
            await jest.advanceTimersByTimeAsync(1);
            await jest.advanceTimersByTimeAsync(2 * MINUTE);

            expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
            expect(staying.offline.api.status().pending).toBe(0);
        } finally {
            disconnect();
        }
    });

    it("is sent after a reload, by a page that only reads", async () => {
        const store = new MemoryOfflineStore();
        const before = tab({ store });
        await before.posts.find();
        world.state.online = false;
        await before.posts.update("1", { title: "new" });
        before.offline.dispose();
        world.state.online = true;

        const after = tab({ store });
        await after.posts.find();
        await jest.advanceTimersByTimeAsync(MINUTE);

        expect(world.rows("posts").get("1")).toMatchObject({ title: "new" });
        expect(after.offline.api.status().pending).toBe(0);
    });
});
