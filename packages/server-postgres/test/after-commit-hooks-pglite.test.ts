/**
 * `hooks.afterCommit`: the table hook that runs once the write's transaction
 * has committed, and never for one that rolled back.
 *
 * A real driver over PGlite, through `withAuth` (the way a request writes),
 * the in-process SDK, batches, and the realtime socket. PGlite is one
 * session, so a statement sent straight to it from a hook runs inside whatever
 * transaction that session has open: `txid_current_if_assigned()` is set
 * there once the write has written, and null in a statement of its own. That
 * is how each hook below proves it runs after the COMMIT.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { Server } from "http";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type DataDriver, type TableAfterCommitProps } from "@corabase/types";
import { buildSdkData, compileSchema } from "@corabase/common";
import { WebhookDispatcher } from "@corabase/server";

let mockWssInstance: { on: jest.Mock } | null = null;

// Only the server is replaced, as in the other socket suites.
jest.mock("ws", () => ({
    ...jest.requireActual<typeof import("ws")>("ws"),
    WebSocketServer: jest.fn().mockImplementation(() => {
        const instance = { on: jest.fn(), clients: new Set() };
        mockWssInstance = instance;
        return instance;
    })
}));

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { createPostgresWebSocket } from "../src/websocket";
import { toJsonData } from "../src/services/after-commit-hooks";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { testUser } from "./helpers/spg-a-driver";
import { fakeAuthAdapter, fakeSocketRealtime } from "./helpers/spg-c-socket";

/** What the hooks saw, in the order they ran. */
let log: string[];
/** Every `afterCommit` call's props. */
let seen: TableAfterCommitProps[];
/** The `items` rows PGlite held when each `afterCommit` ran; -1 when it ran inside a write's open transaction. */
let committedCounts: number[];
let db: PGlite;

const rowCount = async (table: string): Promise<number> =>
    (await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM ${table}`)).rows[0].c;

/** The committed `items` rows, or -1 when called inside a transaction that has written. */
const committedItems = async (): Promise<number> => {
    const { rows } = await db.query<{ open: boolean; c: number }>(
        "SELECT txid_current_if_assigned() IS NOT NULL AS open, (SELECT count(*)::int FROM items) AS c"
    );
    return rows[0].open ? -1 : rows[0].c;
};

const items = defineTable("items", {
    columns: {
        id: col.text().primaryKey(),
        title: col.text(),
        stamp: col.timestamp({ withTimezone: true })
    },
    rls: "admin-only",
    hooks: {
        afterSave: async ({ values, context }) => {
            log.push(`afterSave:${String(values.id)}`);
            if (values.title === "refuse") throw new Error("refused in the transaction");
            // A write a hook starts, on the same transaction.
            if (values.title === "spawn") await context.data.table("notes").create({ id: `n-${String(values.id)}`, body: "child" });
            // A nested batch that fails, caught: its savepoint rolls back and the write goes on.
            if (values.title === "swallow") {
                try {
                    await context.data.table("notes").createMany([{ id: "dup", body: "first" }, { id: "dup", body: "again" }]);
                } catch {
                    log.push("caught");
                }
            }
        },
        afterCommit: async (props) => {
            log.push(`afterCommit:${props.operation}:${String(props.id)}`);
            seen.push(props);
            committedCounts.push(await committedItems());
            if (props.values.title === "boom") throw new Error("the mailer is down");
        }
    }
});

const notes = defineTable("notes", {
    columns: { id: col.text().primaryKey(), body: col.text() },
    rls: "admin-only",
    hooks: {
        afterCommit: async ({ operation, id }) => {
            log.push(`afterCommit:${operation}:${String(id)}`);
        }
    }
});

/** A table whose `afterCommit` writes its own table every time: a loop the write-depth limit must stop. */
const echoes = defineTable("echoes", {
    columns: { id: col.serial().primaryKey(), n: col.integer() },
    rls: "admin-only",
    hooks: {
        afterCommit: async ({ values, context }) => {
            await context.data.table("echoes").create({ n: Number(values.n) + 1 });
        }
    }
});

const queryable = (pglite: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await pglite.query<T>(statement, values)).rows })
});

let base: PostgresBackendDriver;
let user: DataDriver;
/** Every webhook delivery queued, with webhooks wired to writes as `create-backend` wires them. */
let deliveries: unknown[];
/** `path:id` of every realtime event. */
let events: string[];

beforeEach(async () => {
    log = [];
    seen = [];
    committedCounts = [];
    db = new PGlite();
    await db.waitReady;
    const compiled = compileSchema([items, notes, echoes]);
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: compiled.map(t => t.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    deliveries = [];
    const webhooks = new WebhookDispatcher({
        jobQueue: {
            enqueue: async (_task: string, payload: unknown) => {
                deliveries.push(payload);
                return "job";
            }
        }
    });
    webhooks.setWebhooks(["items", "notes"].map(table =>
        ({ id: table, table, events: ["INSERT"], url: "https://hooks.example/x", enabled: true })));
    registry.addMutationListener({
        watches: slug => webhooks.watchesTable(slug),
        afterSave: async ({ table, id, values }) => {
            webhooks.enqueueEntityChange(table.slug, "INSERT", String(id), values);
        }
    });
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const realtime = new RealtimeService(orm, registry);
    events = [];
    jest.spyOn(realtime, "notifyUpdate").mockImplementation(async (path, id) => { events.push(`${path}:${id}`); });
    base = new PostgresBackendDriver(orm, realtime, registry);
    user = await base.withAuth(testUser("u1", ["editor"]));
});

afterEach(async () => {
    await db.close();
});

/** The props without `context`: the part that must be plain JSON. */
function eventOf(props: TableAfterCommitProps): Omit<TableAfterCommitProps, "context"> {
    const { context: _context, ...event } = props;
    return event;
}

describe("afterCommit on a request's write", () => {
    it("runs once the row has committed, after the in-transaction afterSave", async () => {
        await user.save({ path: "items", values: { id: "a", title: "first" }, status: "new" });

        expect(log).toEqual(["afterSave:a", "afterCommit:create:a"]);
        expect(committedCounts).toEqual([1]);
        expect(seen[0]).toMatchObject({ path: "items", operation: "create", id: "a", values: { id: "a", title: "first" } });
        expect(seen[0].table.slug).toBe("items");
    });

    it("never runs when the transaction rolls back", async () => {
        await expect(user.save({ path: "items", values: { id: "r", title: "refuse" }, status: "new" }))
            .rejects.toThrow("refused in the transaction");

        expect(log).toEqual(["afterSave:r"]);
        expect(await rowCount("items")).toBe(0);
    });

    it("cannot fail the write: a throw is logged and the caller still gets the row", async () => {
        const saved = await user.save({ path: "items", values: { id: "b", title: "boom" }, status: "new" });

        expect(saved).toMatchObject({ id: "b", title: "boom" });
        expect(await rowCount("items")).toBe(1);
        expect(log).toEqual(["afterSave:b", "afterCommit:create:b"]);
    });

    it("reports an update with the row before it, and a delete with the row that went", async () => {
        await user.save({ path: "items", values: { id: "u", title: "before" }, status: "new" });
        await user.save({ path: "items", id: "u", values: { title: "after" }, status: "existing" });
        await user.delete({ row: { id: "u", path: "items" } });

        expect(seen.map(props => props.operation)).toEqual(["create", "update", "delete"]);
        expect(seen[1]).toMatchObject({ id: "u", values: { title: "after" }, previousValues: { title: "before" } });
        expect(seen[2]).toMatchObject({ id: "u", values: { id: "u", title: "after" } });
        expect(seen[2].previousValues).toBeUndefined();
        // The delete's hook ran once the row was gone for good.
        expect(committedCounts[2]).toBe(0);
    });

    it("hands JSON data that survives a round trip, and a context with no driver that still acts as the caller", async () => {
        const stamp = new Date("2026-12-07T10:00:00.000Z");
        await user.save({ path: "items", values: { id: "j", title: "json", stamp }, status: "new" });

        const event = eventOf(seen[0]);
        expect(JSON.parse(JSON.stringify(event))).toEqual(event);
        expect(event.values.stamp).toBe("2026-12-07T10:00:00.000Z");
        // What JSON cannot carry as it is, a `bigint` from a column read in that mode, travels as its digits.
        expect(toJsonData({ big: 9007199254740993n })).toEqual({ big: "9007199254740993" });

        const context = seen[0].context;
        expect("driver" in context).toBe(false);
        expect(context.user?.uid).toBe("u1");
        // After the commit, on a connection scope of its own: the row is there.
        const row = await context.data.table("items").findById("j");
        expect(row).toMatchObject({ id: "j", title: "json" });
    });

    it("runs a hook-started write's afterCommit after the commit too, in write order", async () => {
        await user.save({ path: "items", values: { id: "s", title: "spawn" }, status: "new" });

        expect(log).toEqual(["afterSave:s", "afterCommit:create:s", "afterCommit:create:n-s"]);
        expect(await rowCount("notes")).toBe(1);
    });

    it("drops the hooks of a nested batch whose savepoint rolled back, and keeps the write's own", async () => {
        await user.save({ path: "items", values: { id: "c", title: "swallow" }, status: "new" });

        expect(log).toEqual(["afterSave:c", "caught", "afterCommit:create:c"]);
        expect(await rowCount("notes")).toBe(0);
        expect(await rowCount("items")).toBe(1);
    });

    it("sends no webhook and no realtime event for the rows of a nested batch that rolled back", async () => {
        await user.save({ path: "items", values: { id: "c", title: "swallow" }, status: "new" });

        expect(log).toContain("caught");
        expect(await rowCount("notes")).toBe(0);
        expect(deliveries).toMatchObject([{ webhookId: "items", payload: { record: { id: "c" } } }]);
        expect(events).toEqual(["items:c"]);
    });

    it("sends both for a nested write that stayed", async () => {
        await user.save({ path: "items", values: { id: "s", title: "spawn" }, status: "new" });

        expect(deliveries).toHaveLength(2);
        expect(deliveries).toEqual(expect.arrayContaining([
            expect.objectContaining({ webhookId: "items" }),
            expect.objectContaining({ webhookId: "notes" })
        ]));
        expect([...events].sort()).toEqual(["items:s", "notes:n-s"]);
    });

    it("stops an afterCommit that writes its own table forever at the write-depth limit", async () => {
        await user.save({ path: "echoes", values: { n: 0 }, status: "new" });

        const count = await rowCount("echoes");
        expect(count).toBeGreaterThan(1);
        expect(count).toBeLessThanOrEqual(17);
    });
});

describe("afterCommit in a batch", () => {
    it("runs each row's hook after the whole batch committed, in write order", async () => {
        await user.saveMany!({
            path: "items",
            rows: [{ id: "1", title: "one" }, { id: "2", title: "two" }, { id: "3", title: "three" }]
        });

        expect(log).toEqual([
            "afterSave:1", "afterSave:2", "afterSave:3",
            "afterCommit:create:1", "afterCommit:create:2", "afterCommit:create:3"
        ]);
        expect(committedCounts).toEqual([3, 3, 3]);
    });

    it("runs none of them when a row fails and the batch rolls back", async () => {
        await expect(user.saveMany!({
            path: "items",
            rows: [{ id: "1", title: "one" }, { id: "2", title: "refuse" }]
        })).rejects.toThrow();

        expect(seen).toEqual([]);
        expect(await rowCount("items")).toBe(0);
    });

    it("on the server's own driver too, outside any request", async () => {
        await base.saveMany!({
            path: "items",
            rows: [{ id: "x", title: "ex" }, { id: "y", title: "why" }]
        });

        expect(log).toEqual(["afterSave:x", "afterSave:y", "afterCommit:create:x", "afterCommit:create:y"]);
        expect(committedCounts).toEqual([2, 2]);
    });

    it("for a batch of deletes", async () => {
        await base.saveMany!({ path: "items", rows: [{ id: "p", title: "p" }, { id: "q", title: "q" }] });
        log = [];
        committedCounts = [];

        await user.deleteMany!({ path: "items", ids: ["p", "q"] });

        expect(log).toEqual(["afterCommit:delete:p", "afterCommit:delete:q"]);
        expect(committedCounts).toEqual([0, 0]);
    });
});

describe("afterCommit through other doors", () => {
    it("the in-process SDK", async () => {
        const sdk = buildSdkData(user);
        await sdk.table("items").create({ id: "k", title: "sdk" });

        expect(log).toEqual(["afterSave:k", "afterCommit:create:k"]);
        expect(committedCounts).toEqual([1]);
    });

    it("the realtime socket's SAVE and DELETE frames", async () => {
        mockWssInstance = null;
        createPostgresWebSocket({
            server: {} as Server,
            realtimeService: fakeSocketRealtime(),
            driver: base,
            authAdapter: fakeAuthAdapter({
            verifyToken: async () => ({ uid: "u-socket", email: "", roles: ["editor"], isAdmin: false, isAnonymous: false })
        })
        });
        const handlers: Record<string, (raw: Buffer) => Promise<void>> = {};
        const ws = {
            send: jest.fn<(data: string) => void>(),
            on: (event: string, cb: (raw: Buffer) => Promise<void>) => { handlers[event] = cb; },
            readyState: 1,
            close: jest.fn()
        };
        const connection = mockWssInstance!.on.mock.calls.find(call => call[0] === "connection")!;
        (connection[1] as (socket: unknown) => void)(ws);
        const send = (message: unknown) => handlers.message(Buffer.from(JSON.stringify(message)));
        const lastFrame = (): { type: string } => JSON.parse(ws.send.mock.calls[ws.send.mock.calls.length - 1][0]);

        await send({ type: "AUTHENTICATE", requestId: "auth", payload: { token: "t" } });
        await send({ type: "SAVE", requestId: "s1", payload: { path: "items", values: { id: "w", title: "boom" }, status: "new" } });
        expect(lastFrame().type).toBe("SAVE_SUCCESS");
        await send({ type: "DELETE", requestId: "d1", payload: { row: { id: "w", path: "items" } } });
        expect(lastFrame().type).toBe("DELETE_SUCCESS");

        expect(log).toEqual(["afterSave:w", "afterCommit:create:w", "afterCommit:delete:w"]);
        expect(seen[0].context.user?.uid).toBe("u-socket");
        expect(committedCounts).toEqual([1, 0]);
    });
});
