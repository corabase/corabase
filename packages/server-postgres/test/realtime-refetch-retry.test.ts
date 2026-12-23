import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";

/**
 * A read that fails is read again.
 *
 * Every frame is a refetch, asked for by a change. One that failed (its
 * connection lost, the table locked past the statement timeout, the pool full)
 * told its subscribers so and was over: they kept the rows from before the
 * change until somebody wrote to the table again, however long the database
 * had been well.
 */

const fetchCollectionForRest = jest.fn(async (..._args: unknown[]): Promise<Record<string, unknown>[]> => []);
const fetchOneForRest = jest.fn(async (..._args: unknown[]): Promise<Record<string, unknown> | null> => null);
const count = jest.fn(async (..._args: unknown[]) => 1);
jest.mock("../src/services/dataService", () => ({
    DataService: jest.fn().mockImplementation(() => ({
        fetchCollectionForRest,
        fetchOneForRest,
        count,
        cursorFor: jest.fn().mockReturnValue(undefined)
    }))
}));

import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { logger } from "@corabase/server";
import { RealtimeService } from "../src/services/realtimeService";
import { FixtureTableRegistry } from "./helpers/tables";
import { fakeCallContextDriver, fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";
import { recordingDb } from "./helpers/spg-c-db";

const table = (slug: string): LegacyCollectionConfig => ({
    slug,
    name: slug,
    table: slug,
    properties: { id: { type: "number", isId: true }, title: { type: "string" } }
});
const ALICE = { uid: "alice", roles: ["editor"] };

const lostConnection = () => new Error("Connection terminated unexpectedly");
const timedOut = () => new Error("Failed query", { cause: Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }) });
const noTable = () => new Error("Failed query", { cause: Object.assign(new Error("relation \"posts\" does not exist"), { code: "42P01" }) });

const noPrivilege = () => new Error("Failed query", { cause: Object.assign(new Error("permission denied for table posts"), { code: "42501" }) });

let service: RealtimeService;
/** What the table holds; every read answers it, or throws `fault`. */
let title: string;
let fault: (() => Error) | undefined;

const flush = () => jest.advanceTimersByTimeAsync(0);

function connect(clientId: string): FakeRealtimeSocket {
    const ws = fakeRealtimeSocket();
    service.addClient(clientId, ws);
    return ws;
}

/** What the socket heard: each frame's title, total or error code. */
const heard = (ws: FakeRealtimeSocket) => ws.send.mock.calls.map(([text]) => {
    const frame = JSON.parse(text) as { type: string; rows?: { title: string }[]; row?: { title: string } | null; meta?: { total?: number }; payload?: { error?: { code?: string } } };
    if (frame.type === "error") return `error ${frame.payload?.error?.code}`;
    if (frame.type === "single_update") return `row ${frame.row?.title}`;
    return frame.rows?.length ? `rows ${frame.rows[0].title}` : `total ${frame.meta?.total}`;
});

const subscribe = (clientId: string, subscriptionId: string, payload: Record<string, unknown> = {}) =>
    service.handleClientMessage(clientId, { type: "subscribe_collection", payload: { path: "posts", subscriptionId, ...payload } }, ALICE);

async function write(value: string, path = "posts") {
    title = value;
    await service.notifyUpdate(path, "1", { _corabase_invalidated: true });
    await jest.advanceTimersByTimeAsync(350);
}

beforeEach(() => {
    jest.useFakeTimers();
    const registry = new FixtureTableRegistry();
    registry.registerMultiple([table("posts"), table("tags")]);
    service = new RealtimeService(recordingDb().db, registry);
    service.setDataDriver(fakeCallContextDriver());
    title = "before";
    fault = undefined;
    fetchCollectionForRest.mockReset().mockImplementation(async () => {
        if (fault) throw fault();
        return [{ id: 1, title }];
    });
    fetchOneForRest.mockReset().mockImplementation(async () => {
        if (fault) throw fault();
        return { id: 1, title };
    });
    count.mockReset().mockResolvedValue(1);
});

afterEach(async () => {
    await service.destroy();
    jest.useRealTimers();
});

describe("a refetch that failed", () => {
    it.each([["a lost connection", lostConnection, "DATABASE_UNAVAILABLE"], ["a statement timeout", timedOut, "DATABASE_STATEMENT_TIMEOUT"]])(
        "on %s reaches every subscriber once it can be read, with no write after it", async (_what, error, code) => {
            const a = connect("a");
            const b = connect("b");
            await subscribe("a", "s");
            await subscribe("b", "s");
            const one = connect("c");
            await service.handleClientMessage("c", { type: "subscribe_one", payload: { path: "posts", id: 1, subscriptionId: "one" } }, ALICE);
            await flush();
            fault = error;
            await write("after");
            fault = undefined;
            await jest.advanceTimersByTimeAsync(2_000);

            expect(heard(a)).toEqual(["rows before", `error ${code}`, "rows after"]);
            expect(heard(one)).toEqual(["row before", `error ${code}`, "row after"]);
            expect(heard(b)).toEqual(["rows before", `error ${code}`, "rows after"]);
        });

    it("is reported once, however long the outage, and again in the next one", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        for (const value of ["first", "second"]) {
            fault = lostConnection;
            await write(value);
            await jest.advanceTimersByTimeAsync(10 * 60_000);
            fault = undefined;
            await jest.advanceTimersByTimeAsync(31_000);
        }
        expect(heard(ws)).toEqual([
            "rows before", "error DATABASE_UNAVAILABLE", "rows first", "error DATABASE_UNAVAILABLE", "rows second"
        ]);
    });

    it("sends the rows again when they are what the subscriber last had: it is showing an error", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        fault = lostConnection;
        await write("before");
        fault = undefined;
        await jest.advanceTimersByTimeAsync(2_000);
        expect(heard(ws)).toEqual(["rows before", "error DATABASE_UNAVAILABLE", "rows before"]);
    });

    it("answers a change made meanwhile with one read, soon after it", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        fault = lostConnection;
        await write("lost");
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        fault = undefined;
        fetchCollectionForRest.mockClear();
        await write("newest");
        expect(heard(ws).slice(-1)).toEqual(["rows newest"]);
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(fetchCollectionForRest).toHaveBeenCalledTimes(1);
    });

    it("does not lose a change made while the failing read runs", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        let fail: (error: Error) => void = () => undefined;
        fetchCollectionForRest.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
        await write("first");
        title = "second";
        await service.notifyUpdate("posts", "1", { _corabase_invalidated: true });
        fail(lostConnection());
        await jest.advanceTimersByTimeAsync(2_000);
        expect(heard(ws)).toEqual(["rows before", "error DATABASE_UNAVAILABLE", "rows second"]);
    });

    it("is not read again for nobody", async () => {
        connect("a");
        await subscribe("a", "s");
        await flush();
        fault = lostConnection;
        await write("after");
        await service.handleClientMessage("a", { type: "unsubscribe", subscriptionId: "s" });
        fetchCollectionForRest.mockClear();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(fetchCollectionForRest).not.toHaveBeenCalled();
    });

    it("is read a few times when the table is not there: a migration may be putting it back", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        fault = noTable;
        await write("during");
        await jest.advanceTimersByTimeAsync(5_000);
        fault = undefined;
        title = "after";
        await jest.advanceTimersByTimeAsync(10_000);
        expect(heard(ws)).toEqual(["rows before", "error 42P01", "rows after"]);

        fault = noTable;
        await write("dropped");
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        fetchCollectionForRest.mockClear();
        await jest.advanceTimersByTimeAsync(60 * 60_000);
        expect(fetchCollectionForRest).not.toHaveBeenCalled();

        fault = undefined;
        await write("back");
        expect(heard(ws).slice(-1)).toEqual(["rows back"]);
    });

    it("is not read again when the refusal is final: a privilege the role lacks", async () => {
        const ws = connect("a");
        await subscribe("a", "s");
        await flush();
        fault = noPrivilege;
        await write("after");
        fetchCollectionForRest.mockClear();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(fetchCollectionForRest).not.toHaveBeenCalled();
        expect(heard(ws)).toEqual(["rows before", "error 42501"]);
    });
});

describe("a count that is refused for good", () => {
    it("is reported, and not asked again", async () => {
        const ws = connect("a");
        await subscribe("a", "n", { countOnly: true, limit: 1 });
        await flush();
        count.mockRejectedValue(noPrivilege());
        await write("after");
        count.mockClear();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(count).not.toHaveBeenCalled();
        expect(heard(ws)).toEqual(["total 1", "error 42501"]);
    });
});

describe("an in-process listener", () => {
    const listen = (seen: unknown[], errors: unknown[], onRows: (rows: unknown) => void = () => undefined) =>
        service.startDataDriverSubscription("drv", {
            type: "collection",
            path: "posts",
            collectionRequest: {},
            authContext: ALICE,
            onError: (error) => errors.push(error)
        }, (rows) => {
            seen.push(rows);
            onRows(rows);
        });

    it("hears of the failure once, then the rows", async () => {
        const seen: unknown[] = [];
        const errors: unknown[] = [];
        listen(seen, errors);
        await flush();
        fault = lostConnection;
        await write("after");
        await jest.advanceTimersByTimeAsync(60_000);
        fault = undefined;
        await jest.advanceTimersByTimeAsync(31_000);
        expect(errors).toHaveLength(1);
        expect(seen).toEqual([[{ id: 1, title: "before" }], [{ id: 1, title: "after" }]]);
    });

    it.each(["posts/1/nope", "nope/1/posts", "posts/1"])("is told once of a path that leads to no table, and it is not read again: %s", async (path) => {
        const failed = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        // What the driver's own walk of such a path ends in.
        fault = () => new Error("Relation 'nope' not found in table 'posts'");
        const errors: unknown[] = [];
        const timers = jest.getTimerCount();
        service.startDataDriverSubscription("drv", {
            type: "collection", path, collectionRequest: {}, authContext: ALICE, onError: (error) => errors.push(error)
        }, () => undefined);
        await flush();
        expect(errors).toHaveLength(1);
        // No next read is arranged.
        expect(jest.getTimerCount()).toBe(timers);
        failed.mockRestore();
    });

    it("that throws on its rows is not handed them again and again", async () => {
        const seen: unknown[] = [];
        listen(seen, [], () => { throw new Error("the listener's own"); });
        await flush();
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(seen).toHaveLength(1);
    });
});

describe("a table nobody can read", () => {
    it("does not stop another table's subscribers from hearing of a write", async () => {
        // A lock on `posts`: every read of it hangs until the statement
        // timeout. Its principals alone fill every slot there is.
        for (let i = 0; i < 12; i++) {
            connect(`p${i}`);
            await service.handleClientMessage(`p${i}`, { type: "subscribe_collection", payload: { path: "posts", subscriptionId: "s" } }, { uid: `user${i}`, roles: [] });
        }
        const other = connect("t");
        await service.handleClientMessage("t", { type: "subscribe_collection", payload: { path: "tags", subscriptionId: "s" } }, ALICE);
        await flush();
        fetchCollectionForRest.mockImplementation((path) => path === "posts"
            ? new Promise((_resolve, reject) => setTimeout(() => reject(timedOut()), 30_000))
            : Promise.resolve([{ id: 1, title }]));
        await write("locked");
        await write("tagged", "tags");
        await jest.advanceTimersByTimeAsync(1_500);
        expect(heard(other)).toEqual(["rows before", "rows tagged"]);
    });
});
