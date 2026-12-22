/**
 * A write by a caller who is served a column masked, or not at all: what the
 * server keeps about it is the row the table holds, not the caller's view.
 *
 * History recorded the mask, so an admin's revert to that version wrote
 * `****34` over the account number, and the entry of a deleted row held the
 * mask as the only copy left. The realtime pre-filter judged a list filtered on
 * the column by the mask too, and the list kept a row that had changed.
 *
 * Everything the caller is answered stays masked: the write, its history and
 * a revert.
 *
 * Against a real Postgres (PGlite).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineTable, type BatchWriteProps, type SaveManyProps, type User } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createHistoryRoutes, type HonoEnv } from "@corabase/server";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { HistoryService } from "../src/history/HistoryService";
import { ensureHistoryTableExists } from "../src/history/ensure-history-table";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { testUser } from "./helpers/spg-b-fixtures";

type Row = Record<string, unknown>;

const accounts = defineTable("accounts", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        name: col.text(),
        iban: col.text().access({ read: ["admin"], mask: { kind: "last", keep: 2 } }),
        balance: col.integer().access({ read: ["admin"] }),
        pin: col.text().private()
    },
    history: true,
    rls: "admin-only"
});

const COMPILED = compileSchema([accounts]);
const PLAIN = testUser({ uid: "u1", roles: ["user"] });
const ADMIN = testUser({ uid: "u3", roles: ["admin"] });
const IBAN = "ES001234";

let db: PGlite;
let driver: PostgresBackendDriver;
let realtime: RealtimeService;
let historyService: HistoryService;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(renderPostgresDdl(planSchema(COMPILED, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({
        client: { query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows }) },
        tables: COMPILED.map(t => t.descriptor),
        defaultSchema: "public"
    });
    const registry = new PostgresTableRegistry();
    registry.registerTables(COMPILED);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const state = await ensureHistoryTableExists(orm);
    historyService = new HistoryService(orm, undefined, { ...state, pruneOnRecord: false });
    realtime = new RealtimeService(orm, registry);
    driver = new PostgresBackendDriver(orm, realtime, registry, undefined, undefined, historyService);
    realtime.setDataDriver(driver);
});

beforeEach(async () => {
    await db.exec(`
        TRUNCATE accounts RESTART IDENTITY;
        TRUNCATE cora.entity_history;
        INSERT INTO accounts (name, iban, balance, pin) VALUES ('ada', '${IBAN}', 100, '9999');
    `);
});

afterAll(async () => {
    await realtime.destroy();
    await db.close();
});

/** A request to the history routes as `user`. */
async function history(user: User, path = "", method = "GET"): Promise<{ status: number; body: { data: unknown } }> {
    const router = new Hono<HonoEnv>();
    router.use("/*", async (c, next) => {
        c.set("driver", await driver.withAuth(user));
        c.set("user", user);
        await next();
    });
    router.route("/api/data", createHistoryRoutes({
        historyService,
        tables: () => ({ descriptors: COMPILED.map(t => t.descriptor) }),
        driver
    }));
    const res = await router.request(`/api/data/accounts/1/history${path}`, { method });
    return { status: res.status, body: await res.json() as { data: unknown } };
}

const storedEntries = async (): Promise<{ id: string; action: string; values: Row; previous_values: Row | null; changed_fields: string[] | null }[]> =>
    (await db.query<{ id: string; action: string; values: Row; previous_values: Row | null; changed_fields: string[] | null }>(
        "SELECT id, action, \"values\", previous_values, changed_fields FROM cora.entity_history ORDER BY updated_at"
    )).rows;
const account = async (): Promise<Row> => (await db.query<Row>("SELECT name, iban, balance FROM accounts WHERE id = 1")).rows[0];

describe("a write by a caller who is served a column masked", () => {
    it("records the stored row in history, and answers the caller with the mask", async () => {
        const saved = await (await driver.withAuth(PLAIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada2" } });
        expect(saved).toEqual({ id: 1, name: "ada2", iban: "****34" });

        const [entry] = await storedEntries();
        expect(entry.values).toEqual({ id: 1, name: "ada2", iban: IBAN, balance: 100 });
        expect(entry.changed_fields).toEqual(["name"]);
        expect(entry.previous_values).toEqual({ name: "ada" });
    });

    it("serves that entry masked to the caller, and in clear to the admin", async () => {
        await (await driver.withAuth(PLAIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada2" } });

        const plain = await history(PLAIN);
        expect(plain.status).toBe(200);
        expect(plain.body.data).toMatchObject([{ values: { id: 1, name: "ada2", iban: "****34" } }]);
        const text = JSON.stringify(plain.body);
        expect(text).not.toContain(IBAN);
        expect(text).not.toContain("balance");

        const admin = await history(ADMIN);
        expect(admin.body.data).toMatchObject([{ values: { iban: IBAN, balance: 100 } }]);
        // `.private()` is in no entry, whoever reads it.
        expect(JSON.stringify(await storedEntries())).not.toContain("9999");
    });

    it("leaves the value in place when an admin reverts to that version", async () => {
        await (await driver.withAuth(PLAIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada2" } });
        const [entry] = await storedEntries();
        await (await driver.withAuth(ADMIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada3" } });

        const reverted = await history(ADMIN, `/${entry.id}/revert`, "POST");
        expect(reverted.status).toBe(200);
        expect(await account()).toEqual({ name: "ada2", iban: IBAN, balance: 100 });
    });

    it("answers the caller's own revert masked, and does not restore a column they cannot read", async () => {
        await (await driver.withAuth(PLAIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada2" } });
        const [entry] = await storedEntries();
        await (await driver.withAuth(ADMIN)).save({
            path: "accounts", id: "1", status: "existing", values: { name: "ada3", iban: "ES009999" }
        });

        const reverted = await history(PLAIN, `/${entry.id}/revert`, "POST");
        expect(reverted.status).toBe(200);
        expect(reverted.body.data).toEqual({ id: 1, name: "ada2", iban: "****99" });
        expect(await account()).toEqual({ name: "ada2", iban: "ES009999", balance: 100 });
    });

    it("records a deleted row as it was stored", async () => {
        await (await driver.withAuth(PLAIN)).delete({ row: { path: "accounts", id: "1" } });
        const [entry] = await storedEntries();
        expect(entry.action).toBe("delete");
        expect(entry.values).toEqual({ id: 1, name: "ada", iban: IBAN, balance: 100 });
    });

    it("reaches a live list filtered on the masked column", async () => {
        const live = await driver.withAuth(ADMIN);
        const frames: Row[][] = [];
        const unsubscribe = live.listenCollection!({
            path: "accounts", filter: { iban: ["==", IBAN] }, onUpdate: rows => frames.push(rows)
        });
        const settle = () => new Promise(resolve => setTimeout(resolve, 600));
        await settle();
        await (await driver.withAuth(PLAIN)).save({ path: "accounts", id: "1", status: "existing", values: { name: "ada2" } });
        await settle();
        unsubscribe();
        expect(frames.at(-1)!.map(row => row.name)).toEqual(["ada2"]);
    });
});

describe("a batch `$ref` to a value the caller is served masked", () => {
    const copyIban = (ref: string): BatchWriteProps<Row> => ({
        operations: [
            { op: "create", path: "accounts", ref: "a", values: { name: "first", iban: "ES9977" } },
            { op: "create", path: "accounts", values: { name: { $ref: ref } } }
        ]
    });

    it("is refused, so the mask is never stored as the value", async () => {
        const plain = await driver.withAuth(PLAIN);
        await expect(plain.batchWrite!(copyIban("a.iban"))).rejects.toMatchObject({ statusCode: 400, code: "INVALID_BATCH_REF" });
        expect((await db.query("SELECT 1 FROM accounts")).rows).toHaveLength(1);
    });

    it("still resolves for a caller who reads the value, and for the other columns", async () => {
        await (await driver.withAuth(ADMIN)).batchWrite!(copyIban("a.iban"));
        await (await driver.withAuth(PLAIN)).batchWrite!(copyIban("a.name"));
        expect((await db.query<Row>("SELECT name FROM accounts ORDER BY id")).rows.map(row => row.name))
            .toEqual(["ada", "first", "ES9977", "first", "first"]);
    });
});

describe("an upsert's `where` on a column the caller may not read", () => {
    const upsertWhere = (field: string, value: unknown, count: number): SaveManyProps<Row> => ({
        path: "accounts",
        rows: Array.from({ length: count }, (_, i) => ({ id: i + 1, name: "guess" })),
        upsert: true,
        conflictWhere: { [field]: [">=", value] }
    });

    // Which rows it updated would answer a guess at the hidden value.
    it.each([
        ["one row", "balance", 1, "FIELD_NOT_READABLE"],
        ["several rows", "balance", 2, "FIELD_NOT_READABLE"],
        ["one row, masked", "iban", 1, "FIELD_NOT_READABLE"]
    ])("is refused for %s", async (_, field, count, code) => {
        const plain = await driver.withAuth(PLAIN);
        await expect(plain.saveMany!(upsertWhere(field, field === "iban" ? "ES00" : 50, count))).rejects.toMatchObject({ code });
        expect((await db.query<Row>("SELECT name FROM accounts")).rows).toEqual([{ name: "ada" }]);
    });

    it("does not say a private column is there", async () => {
        const plain = await driver.withAuth(PLAIN);
        await expect(plain.saveMany!(upsertWhere("pin", "0", 1))).rejects.toMatchObject({ statusCode: 400 });
    });

    it("applies for a caller who reads it, and on a column everyone reads", async () => {
        await (await driver.withAuth(ADMIN)).saveMany!(upsertWhere("balance", 50, 1));
        expect((await db.query<Row>("SELECT name FROM accounts")).rows).toEqual([{ name: "guess" }]);
        await (await driver.withAuth(PLAIN)).saveMany!({ ...upsertWhere("name", "a", 1), rows: [{ id: 1, name: "again" }] });
        expect((await db.query<Row>("SELECT name FROM accounts")).rows).toEqual([{ name: "again" }]);
    });
});
