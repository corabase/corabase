import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";

/**
 * A captured change taken for the echo of this server's own write still
 * reaches every list the write did not ask.
 *
 * A write made here asks its lists to refetch at once, and its commit then
 * comes back through change capture; that echo is dropped rather than asking
 * them twice. But a write that says what it did to the row asks only the lists
 * the row was or is in — and the drop was for all of them. Somebody else's
 * change to the same row inside the window was taken for the echo, so the list
 * it moved the row into was never told, and stayed wrong until the next change.
 */

const fetchCollectionForRest = jest.fn(async (..._args: unknown[]) => [] as Record<string, unknown>[]);
const fetchOneForRest = jest.fn(async (..._args: unknown[]): Promise<Record<string, unknown> | null> => null);
jest.mock("../src/services/dataService", () => ({
    DataService: jest.fn().mockImplementation(() => ({
        fetchCollectionForRest,
        fetchOneForRest,
        count: jest.fn(async () => 0),
        cursorFor: jest.fn().mockReturnValue(undefined)
    }))
}));

import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import type { CdcChangeEvent } from "../src/services/cdc/CdcListener";
import type { RowChangeImage } from "../src/services/realtime-prefilter";
import { RealtimeService } from "../src/services/realtimeService";
import { FixtureTableRegistry } from "./helpers/tables";
import { fakeCallContextDriver, fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { recordingDb, type RecordedStatement } from "./helpers/spg-c-db";

const notes: LegacyCollectionConfig = {
    slug: "notes",
    name: "Notes",
    table: "notes",
    properties: {
        id: { type: "number", isId: "increment" },
        owner: { type: "string" },
        title: { type: "string" }
    }
};

let service: RealtimeService;
let statements: RecordedStatement[];

async function flush() {
    for (let i = 0; i < 40; i++) await Promise.resolve();
}

/** Who has read since `from`, by the uid each refetch was scoped to. */
const readersSince = (from: number) =>
    [...new Set(statements.slice(from).flatMap(s => [...JSON.stringify(s).matchAll(/\b(alice|bob|carol|watcher|single)\b/g)].map(m => m[1])))].sort();

/** Who refetches because of `changes`. */
async function refetchedBy(changes: () => Promise<void>): Promise<string[]> {
    const from = statements.length;
    await changes();
    jest.advanceTimersByTime(1500);
    await flush();
    return readersSince(from);
}

const row = (owner: string, title = "t") => ({ id: 1, owner, title });
const written = (image: RowChangeImage) => service.notifyUpdate("notes", "1", { id: 1 }, undefined, true, "app", image);

/** Route a captured change the way the listener hands one on. */
async function captured(event: Partial<CdcChangeEvent>) {
    Reflect.apply(Reflect.get(service, "handleCdcEvents"), service, [[{ schema: "public", table: "notes", op: "UPDATE", row: { id: 1 }, ...event }]]);
    await flush();
}
/** The change as the WAL carries it: the new row whole, the old one unknown. */
const streamed = (owner: string, title = "t") => captured({ values: { before: undefined, after: { id: "1", owner, title } } });
/** The change as the capture trigger sends it: the key alone. */
const notified = () => captured({});

async function subscribe(uid: string, payload: Record<string, unknown>, type = "subscribe_collection") {
    service.addClient(uid, fakeRealtimeSocket());
    await service.handleClientMessage(uid, { type, payload: { path: "notes", subscriptionId: "s", ...payload } }, { uid, roles: ["user"] });
}

beforeEach(async () => {
    jest.useFakeTimers();
    const recording = recordingDb();
    statements = recording.statements;
    const registry = new FixtureTableRegistry();
    registry.registerMultiple([notes]);
    service = new RealtimeService(recording.db, registry);
    service.setDataDriver(fakeCallContextDriver());
    // Switched on the way `enableCdc()` would, without a LISTEN connection.
    Reflect.set(service, "cdcTableMap", Reflect.apply(Reflect.get(service, "buildCdcTableMap"), service, []));
    Reflect.set(service, "cdcActive", true);
    for (const owner of ["alice", "bob", "carol"]) await subscribe(owner, { filter: { owner: ["==", owner] } });
    await subscribe("watcher", {});
    await subscribe("single", { id: "1" }, "subscribe_one");
    await flush();
});

afterEach(async () => {
    await service.destroy();
    jest.useRealTimers();
});

describe("a change that arrives where a write's echo is expected", () => {
    it("reaches the list another writer moved the row into", async () => {
        expect(await refetchedBy(async () => {
            await written({ before: row("alice"), after: row("carol") });
            jest.advanceTimersByTime(100);
            await streamed("bob");
        })).toEqual(["alice", "bob", "carol", "single", "watcher"]);
    });

    it("asks nobody else when it is the echo, from the WAL or from a trigger", async () => {
        for (const echo of [() => streamed("carol"), notified]) {
            expect(await refetchedBy(async () => {
                await written({ before: row("alice"), after: row("carol") });
                jest.advanceTimersByTime(20);
                await echo();
            })).toEqual(["alice", "carol", "single", "watcher"]);
            expect(fetchOneForRest.mock.calls.length).toBeGreaterThan(0);
        }
    });

    it("leaves the refetch the write scheduled on its own clock", async () => {
        const from = statements.length;
        await written({ before: row("carol"), after: row("carol", "new") });
        jest.advanceTimersByTime(200);
        await streamed("carol", "new");
        jest.advanceTimersByTime(110);
        await flush();
        expect(readersSince(from)).toEqual(["carol", "single", "watcher"]);
    });

    it("asks again a list whose read had already started", async () => {
        // A write every 200 ms never goes quiet, so the reads start at the
        // one-second ceiling, in the middle of a window.
        for (let i = 0; i < 5; i++) {
            await written({ before: row("carol", `${i}`), after: row("carol", `${i + 1}`) });
            jest.advanceTimersByTime(i === 4 ? 210 : 200);
            await flush();
        }
        expect(await refetchedBy(() => streamed("carol", "from psql"))).toEqual(["carol", "single", "watcher"]);
    });
});

describe("a write no echo is coming for", () => {
    it("whose echo came first does not swallow the next change to the row", async () => {
        for (const change of [() => streamed("bob"), notified]) {
            expect(await refetchedBy(async () => {
                await change();
                await written({ before: row("alice"), after: row("carol") });
            })).toContain("carol");
            await notified();
            jest.advanceTimersByTime(290);
            await written({ before: row("alice"), after: row("carol") });
            // The reads the early echo scheduled start here.
            jest.advanceTimersByTime(20);
            await flush();
            expect(await refetchedBy(notified)).toEqual(["alice", "bob", "carol", "single", "watcher"]);
        }
    });

    it("because it changed nothing on the row does not swallow the next change to it", async () => {
        expect(await refetchedBy(async () => {
            await written({ before: row("alice"), after: row("alice") });
            await notified();
        })).toEqual(["alice", "bob", "carol", "single", "watcher"]);
    });

    it("is still told apart when more changes arrive than are remembered", async () => {
        const flood = Array.from({ length: 1500 }, (_, i) => ({ schema: "public", table: "notes", op: "UPDATE" as const, row: { id: i + 1 } }));
        Reflect.apply(Reflect.get(service, "handleCdcEvents"), service, [flood]);
        await flush();
        jest.advanceTimersByTime(290);
        await written({ before: row("alice"), after: row("carol") });
        jest.advanceTimersByTime(20);
        await flush();
        expect(await refetchedBy(notified)).toEqual(["alice", "bob", "carol", "single", "watcher"]);
        expect(Reflect.get(service, "unpairedCdc").size).toBeLessThanOrEqual(1000);
    });
});
