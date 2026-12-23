/**
 * A tab closed in the middle of sending what another one queued.
 *
 * Closed at every step: before and after each thing it does with the store,
 * each message to the other tabs, each request and its answer. Nothing it would
 * have done later happens. Whatever it left half done, the tab that stays, and
 * one opened later, end with the rows the server has.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { LiveResult } from "@corabase/types";
import { isOfflineError, type OfflineManager } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import { connectTabs, offlineWorld, type OfflineWorld } from "./support/offline-world";
import type { Row } from "./support/offline-fake-server";

const MINUTE = 60_000;

/** The life of the tab that is closed: `at` steps into its replay it does nothing more. */
class Life {
    /** What it did, since it began to send. */
    did: string[] | undefined;
    over = false;
    constructor(private readonly at: number) {}
    /** Whether the tab is still open for what comes next. */
    goesOn(what: string): boolean {
        if (this.over || !this.did) return !this.over;
        this.over = this.did.length === this.at;
        this.did.push(what);
        return !this.over;
    }
    /** Never settles once the tab is closed. */
    async step(what: string): Promise<void> {
        if (!this.goesOn(what)) await new Promise<never>(() => undefined);
    }
}

/** What a tab does with the store both tabs keep, one step before and one after. */
function storeOf(disk: MemoryOfflineStore, life: Life): MemoryOfflineStore {
    return new Proxy(disk, {
        get(target, name) {
            const member: unknown = Reflect.get(target, name);
            if (typeof member !== "function") return member;
            return async (...args: unknown[]) => {
                const what = `${String(name)} ${JSON.stringify(args)}`;
                await life.step(`before ${what}`);
                const result: unknown = await Reflect.apply(member, target, args);
                await life.step(`after ${what}`);
                return result;
            };
        }
    });
}

interface Case {
    name: string;
    serialIds: boolean;
    /** What the tab that stays does before the other one sends. */
    write(posts: ReturnType<OfflineWorld["client"]>): Promise<unknown>;
    ends: string[];
}
const cases: Case[] = [
    { name: "a row the server numbers", serialIds: true, write: (posts) => posts.create({ title: "new" }), ends: ["new", "old"] },
    {
        name: "two rows the server numbers", serialIds: true, ends: ["new", "newer", "old"],
        write: async (posts) => { await posts.create({ title: "new" }); await posts.create({ title: "newer" }); }
    },
    {
        name: "a row the server numbers and an edit of it", serialIds: true, ends: ["changed", "old"],
        write: async (posts) => {
            const row = await posts.create({ title: "new" });
            await posts.update(row.id as string, { title: "changed" });
        }
    },
    { name: "rows of a bulk write the server numbers", serialIds: true, write: (posts) => posts.createMany([{ title: "new" }, { title: "newer" }]), ends: ["new", "newer", "old"] },
    { name: "a row that brings its id", serialIds: false, write: (posts) => posts.create({ title: "new" }), ends: ["new", "old"] },
    { name: "an edit", serialIds: false, write: (posts) => posts.update("1", { title: "changed" }), ends: ["changed"] },
    { name: "a delete", serialIds: false, write: (posts) => posts.delete("1"), ends: [] }
];

describe("a tab closed while it sends what another one queued", () => {
    let disconnect: () => void;
    const open: OfflineManager[] = [];
    beforeEach(() => {
        jest.useFakeTimers();
        disconnect = connectTabs();
    });
    afterEach(() => {
        for (const offline of open.splice(0)) offline.dispose();
        disconnect();
        jest.useRealTimers();
    });

    /** What is wrong in the end when the tab is closed `at` steps in, and whether it got that far. */
    const closeAt = async (at: number, { serialIds, write, ends }: Case, later: "online" | "offline") => {
        const world = offlineWorld({ serialIds });
        world.rows("posts").set("1", { id: serialIds ? 1 : "1", title: "old" });
        const disk = new MemoryOfflineStore();
        const life = new Life(at);
        const stays = world.tab({ store: disk, crossTab: true });
        const closed = world.tab({ store: storeOf(disk, life), crossTab: true, syncIntervalMs: 0 });
        open.push(stays.offline, closed.offline);
        const posts = stays.table("posts");
        let shown: LiveResult<Row> | undefined;
        posts.observe(undefined, (result) => { shown = result; }, () => undefined);
        await closed.table("posts").find();
        await jest.advanceTimersByTimeAsync(100);
        world.state.online = false;
        await posts.find();
        await write(posts);
        await jest.advanceTimersByTimeAsync(0);
        world.state.online = true;
        // The connection goes with the tab: before the server had the request, or after it.
        const wire = (when: string) => async ({ op }: { op: string }) => {
            if (!life.over && !life.goesOn(`${when} ${op}`)) throw new TypeError("Failed to fetch");
        };
        world.state.gate = wire("sending");
        world.state.answerGate = wire("answering");
        life.did = [];
        void closed.offline.api.sync();
        for (let i = 0; i < 40 && !life.over; i++) await jest.advanceTimersByTimeAsync(1);
        const reached = life.over;
        closed.offline.dispose();
        life.over = true;
        world.state.gate = world.state.answerGate = undefined;
        if (later === "offline") world.state.online = false;
        for (let i = 0; i < 8; i++) await jest.advanceTimersByTimeAsync(MINUTE / 2);
        const titles = (rows: Row[] | undefined) => rows?.map((row) => String(row.title)).sort();
        const opened = world.tab({ store: disk, crossTab: true });
        open.push(opened.offline);
        // Offline: a list no page is kept of, which is every row this device holds.
        const list = later === "online" ? undefined : { limit: 49 };
        const read = async ({ offline, table }: typeof stays) => {
            const { data } = await table("posts").find(list).catch((error) => {
                if (isOfflineError(error)) return { data: [] };
                throw error;
            });
            // A temporary id is for as long as the row is still to be sent.
            const left = offline.api.status().pending === 0 ? data.filter(({ id }) => Number(id) < 0) : [];
            return [...titles(data) ?? [], ...left.map(({ id }) => `still ${String(id)}`)];
        };
        const found = {
            ...(later === "online" ? { shown: titles(shown?.data), server: titles([...world.rows("posts").values()]) } : {}),
            stays: await read(stays),
            opened: await read(opened)
        };
        for (const offline of open.splice(0)) offline.dispose();
        const want = Object.fromEntries(Object.keys(found).map((key) => [key, ends]));
        return { reached, wrong: JSON.stringify(found) === JSON.stringify(want) ? undefined : { at, closed: life.did.at(-1)?.slice(0, 160), ...found } };
    };

    for (const each of cases) {
        for (const later of ["online", "offline"] as const) {
            it(`leaves ${each.name} as the server has it, ${later} afterwards`, async () => {
                const wrong: unknown[] = [];
                let at = 0;
                for (let reached = true; reached; at++) {
                    const outcome = await closeAt(at, each, later);
                    reached = outcome.reached;
                    if (outcome.wrong) wrong.push(outcome.wrong);
                }
                expect(wrong).toEqual([]);
                // It really was closed at different points of the replay.
                expect(at).toBeGreaterThan(10);
            });
        }
    }
});
