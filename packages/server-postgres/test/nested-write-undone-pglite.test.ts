/**
 * A write that fails is undone whole, whoever catches the failure: its row,
 * what its hooks wrote, its history, jobs, webhooks, realtime events and
 * `afterCommit`.
 *
 * Inside a request the savepoint covered only the row's own statement. A
 * nested `context.data` write refused by its own `afterSave` or `afterDelete`,
 * and caught by the hook that made it, had released that savepoint already:
 * the refused row committed with the write around it, and its `afterCommit`
 * ran.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { col, defineTable, type CorabaseCallContext, type DataDriver } from "@corabase/types";

import { currentWriteScope } from "../src/services/write-transaction-scope";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { webhookLog } from "./helpers/webhook-log";

/** What the `orders` table's `afterSave` does. Swapped per test. */
let inHook: (context: CorabaseCallContext) => Promise<unknown>;
let committed: string[];
let caught: string[];

const attempt = async (write: () => Promise<unknown>) => {
    try {
        await write();
    } catch (error) {
        caught.push(error instanceof Error ? error.message : String(error));
    }
};

const orders = defineTable("orders", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    rls: "admin-only",
    history: true,
    hooks: {
        afterSave: async ({ context }) => { await inHook(context); },
        afterCommit: ({ id }) => { committed.push(`orders:${String(id)}`); }
    }
});
const strict = defineTable("strict", {
    columns: { id: col.integer().primaryKey(), body: col.text() },
    rls: "admin-only",
    history: true,
    hooks: {
        afterSave: async ({ values, context }) => {
            await currentWriteScope()?.exec("INSERT INTO jobs_stand (note) VALUES ($1)", [String(values.body)]);
            await context.data.table("plain").create({ id: values.id, body: "made by strict" });
            if (values.body === "bad") throw new Error("not allowed");
        },
        afterDelete: ({ values }) => { if (values.body === "keep") throw new Error("keep it"); },
        afterCommit: ({ operation, id }) => { committed.push(`${operation} strict:${String(id)}`); }
    }
});
const plain = defineTable("plain", {
    columns: { id: col.integer().primaryKey(), body: col.text() },
    rls: "admin-only"
});
let stand: PgliteStand;
let user: DataDriver;
let webhooks: string[];
let events: string[];

beforeEach(async () => {
    committed = [];
    caught = [];
    inHook = async () => undefined;
    stand = await pgliteStand([orders, strict, plain], `
        CREATE TABLE jobs_stand (note text);
        INSERT INTO strict VALUES (9, 'keep'), (8, 'keep'), (7, 'go');
        INSERT INTO plain VALUES (50, 'x'), (51, 'x');
    `);
    webhooks = webhookLog(stand.registry, ["orders", "strict"]);
    events = [];
    jest.spyOn(stand.realtime, "notifyUpdate").mockImplementation(async (path, id) => { events.push(`${path}:${id}`); });
    user = await stand.driver.withAuth(ADMIN);
});

afterEach(async () => {
    jest.restoreAllMocks();
    await stand.close();
});

const ids = async (table: string) => (await stand.rows(`SELECT id FROM ${table} ORDER BY id`)).map(row => row.id);
const history = async () => (await stand.rows("SELECT table_name || ':' || entity_id AS entry FROM cora.entity_history ORDER BY 1")).map(row => row.entry);
const jobs = async () => (await stand.rows("SELECT note FROM jobs_stand ORDER BY 1")).map(row => row.note);
const saveOuter = (driver: DataDriver) => driver.save({ path: "orders", values: { id: 1, title: "t" }, status: "new" });

/** Nothing but the outer write happened. */
async function onlyTheOuterWrite(): Promise<void> {
    expect(await ids("orders")).toEqual([1]);
    expect(await ids("strict")).toEqual([7, 8, 9]);
    expect(await ids("plain")).toEqual([50, 51]);
    expect(await jobs()).toEqual([]);
    expect(await history()).toEqual(["orders:1"]);
    expect(committed).toEqual(["orders:1"]);
    expect(webhooks).toEqual(["INSERT orders:1"]);
    expect(events).toEqual(["orders:1"]);
}

describe("a nested write its own hook refuses, caught by the outer hook", () => {
    const driver = () => user;

    it("a create is undone with all it did", async () => {
        inHook = context => attempt(() => context.data.table("strict").create({ id: 1, body: "bad" }));
        await saveOuter(driver());
        expect(caught).toEqual(["not allowed"]);
        await onlyTheOuterWrite();
    });

    it("an update is undone with all it did", async () => {
        inHook = context => attempt(() => context.data.table("strict").update(7, { body: "bad" }));
        await saveOuter(driver());
        expect(caught).toEqual(["not allowed"]);
        await onlyTheOuterWrite();
        expect(await stand.rows("SELECT body FROM strict WHERE id = 7")).toEqual([{ body: "go" }]);
    });

    it("a delete is undone with all it did", async () => {
        inHook = context => attempt(() => context.data.table("strict").delete(9));
        await saveOuter(driver());
        expect(caught).toEqual(["keep it"]);
        await onlyTheOuterWrite();
    });

    it("a nested filtered delete is undone whole", async () => {
        inHook = context => attempt(() => context.driver.deleteWhere!({ path: "strict", filter: { id: [">", 6] } }));
        await saveOuter(driver());
        expect(caught).toHaveLength(1);
        await onlyTheOuterWrite();
    });

    it("a write that stays, stays with all it did", async () => {
        inHook = context => context.data.table("strict").create({ id: 1, body: "good" });
        await saveOuter(driver());
        expect(await ids("strict")).toEqual([1, 7, 8, 9]);
        expect(await ids("plain")).toEqual([1, 50, 51]);
        expect(await jobs()).toEqual(["good"]);
        expect(await history()).toEqual(["orders:1", "strict:1"]);
        expect(committed).toEqual(["orders:1", "create strict:1"]);
        expect(webhooks.sort()).toEqual(["INSERT orders:1", "INSERT strict:1"]);
    });

    it("writes started together do not undo each other", async () => {
        inHook = context => Promise.allSettled([
            context.data.table("strict").create({ id: 1, body: "bad" }),
            context.data.table("strict").create({ id: 2, body: "good" }),
            currentWriteScope()!.exec("INSERT INTO jobs_stand (note) VALUES ('from the outer hook')"),
            context.data.table("strict").create({ id: 3, body: "bad" }),
            context.data.table("plain").create({ id: 60, body: "good" })
        ]);
        await saveOuter(driver());
        expect(await ids("strict")).toEqual([2, 7, 8, 9]);
        expect(await ids("plain")).toEqual([2, 50, 51, 60]);
        expect(await jobs()).toEqual(["from the outer hook", "good"]);
        expect(committed).toEqual(["orders:1", "create strict:2"]);
    });

    it("a write the hook started and did not wait for is part of the write", async () => {
        inHook = async context => { void context.data.table("strict").create({ id: 1, body: "good" }); };
        await saveOuter(driver());
        expect(await ids("strict")).toEqual([1, 7, 8, 9]);
        expect(await ids("plain")).toEqual([1, 50, 51]);
        expect(committed).toEqual(["orders:1", "create strict:1"]);
    });
});

describe("a nested filtered write the database refuses", () => {
    it("is undone on its own when it is one statement", async () => {
        await stand.db.exec("ALTER TABLE plain ADD CONSTRAINT no_y CHECK (body <> 'y')");
        inHook = context => attempt(() => context.driver.updateWhere!({ path: "plain", filter: { body: ["==", "x"] }, values: { body: "y" } }));
        await saveOuter(user);
        expect(caught).toHaveLength(1);
        expect(await ids("orders")).toEqual([1]);
        expect(await stand.rows("SELECT DISTINCT body FROM plain")).toEqual([{ body: "x" }]);
    });
});

describe("what undoing a nested write whole costs", () => {
    const savepoints = async (write: () => Promise<unknown>) => {
        const sent: string[] = [];
        const { query, exec } = stand.db;
        const spies = [
            jest.spyOn(stand.db, "query").mockImplementation((...args) => { sent.push(args[0]); return query.apply(stand.db, args); }),
            jest.spyOn(stand.db, "exec").mockImplementation((...args) => { sent.push(args[0]); return exec.apply(stand.db, args); })
        ];
        await write();
        for (const spy of spies) spy.mockRestore();
        return sent.filter(statement => /savepoint/i.test(statement)).map(statement => statement.replace(/ sp\d+$/i, "").toLowerCase());
    };

    it("nothing for a write a caller started, a batch's rows included", async () => {
        expect(await savepoints(() => saveOuter(user))).toEqual([]);
        expect(await savepoints(() => user.saveMany!({ path: "plain", rows: [{ id: 1 }, { id: 2 }, { id: 3 }] })))
            .toEqual(["savepoint", "release savepoint"]);
    });

    it("one savepoint for a write a hook started", async () => {
        inHook = context => context.data.table("plain").create({ id: 60 });
        expect(await savepoints(() => saveOuter(user))).toEqual(["savepoint", "release savepoint"]);
    });

    it("one savepoint for a batch a hook started", async () => {
        inHook = context => context.driver.saveMany!({ path: "plain", rows: [{ id: 61 }, { id: 62 }] });
        expect(await savepoints(() => saveOuter(user))).toEqual(["savepoint", "release savepoint"]);
    });
});
