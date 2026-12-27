/**
 * A table a caller may add rows to and not read: a contact form, feedback.
 *
 * Postgres holds the row an `INSERT … RETURNING` answers with to the table's
 * SELECT policies, so returning the row, or only its key, made every insert into
 * such a table a 403, `Prefer: return=minimal` included.
 *
 * Real policies, rendered from `rls` as boot renders them, over PGlite: every
 * request runs through `withAuth` as the restricted role, over the REST
 * routes.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineTable, sql, type User } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { RLS_BOOTSTRAP_SQL } from "../src/schema/rls-bootstrap-sql";
import { CORABASE_USER_ROLE } from "../src/security/rls-enforcement";
import { HistoryService } from "../src/history/HistoryService";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { RealtimeService } from "../src/services/realtimeService";
import { RestApiGenerator } from "../../server/src/api/rest/api-generator";
import { errorHandler } from "../../server/src/api/errors";
import type { HonoEnv } from "../../server/src/api/types";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { testUser } from "./helpers/spg-a-driver";

const INSERT_OWN = [{ operation: "insert", ownerField: "userId" }] as const;

const feedback = defineTable("feedback", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        userId: col.text().notNull(),
        body: col.text()
    },
    rls: [...INSERT_OWN]
});

/** What the hooks were handed, in order. */
let hooked: { hook: string; id: unknown; values: Record<string, unknown> }[];

/** Everything the server does with a written row, on a key and columns the database fills. */
const messages = defineTable("messages", {
    columns: {
        id: col.serial().primaryKey(),
        userId: col.text().notNull(),
        body: col.text(),
        rating: col.numeric({ precision: 6, scale: 2 }),
        tags: col.jsonb(),
        note: col.text(),
        loud: col.text().generatedAlwaysAs(sql`upper(body)`),
        status: col.text().default("new"),
        createdAt: col.timestamp({ withTimezone: true }).default(sql`now()`)
    },
    rls: [...INSERT_OWN],
    history: true,
    hooks: {
        afterSave: async ({ id, values, context }) => {
            hooked.push({ hook: "afterSave", id, values });
            if (values.body === "refuse") throw new Error("refused by the hook");
            if (values.body === "nested") {
                await context.data.table("feedback").create({ userId: "u1", body: "from a hook" }, undefined, { returning: false });
            }
        },
        afterCommit: async ({ id, values }) => { hooked.push({ hook: "afterCommit", id, values }); }
    }
});

/** Readable once published: whether the caller sees a new row depends on the row. */
const reviews = defineTable("reviews", {
    columns: {
        id: col.serial().primaryKey(),
        userId: col.text().notNull(),
        published: col.boolean().default(false)
    },
    rls: [...INSERT_OWN, { operation: "select", using: "published" }]
});

/** A `beforeSave` may fill any column, so the API leaves what is required to the database, which asks the policies first. */
const orders = defineTable("orders", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        userId: col.text().notNull(),
        quantity: col.integer().notNull().default(1),
        body: col.text()
    },
    rls: [{ operation: "all", ownerField: "userId" }],
    hooks: { beforeSave: ({ values }) => values }
});

const TABLES = compileSchema([feedback, messages, reviews, orders]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MINIMAL = { Prefer: "return=minimal" };

let db: PGlite;
let driver: PostgresBackendDriver;
let app: Hono<HonoEnv>;
let caller: User;
let recorded: { id: unknown; action: string; values?: Record<string, unknown> | null }[];
let notified: { path: string; id: string; row: Record<string, unknown> | null }[];

const queryable = (pglite: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await pglite.query<T>(statement, values)).rows })
});

const stored = async (table: string) =>
    (await db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY body`)).rows;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(`/api/data/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
});

const errorOf = async (response: Response) => (await response.json() as { error: { code: string; message: string } }).error;

beforeEach(async () => {
    hooked = [];
    recorded = [];
    notified = [];
    caller = testUser("u1", ["editor"]);
    db = new PGlite();
    await db.waitReady;
    await db.exec(`CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN; CREATE ROLE cora_admin NOLOGIN;`);
    await db.exec(RLS_BOOTSTRAP_SQL);
    await db.exec(renderPostgresDdl(planSchema(TABLES, { databaseExtensions: [] }), {
        includePolicies: true, includeSearch: false, includeVector: false
    }));
    // An identity the database alone may fill, as a table made elsewhere can have.
    await db.exec(`
        ALTER TABLE reviews ALTER COLUMN id DROP DEFAULT;
        ALTER TABLE reviews ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY;
        GRANT USAGE ON SCHEMA public, cora TO ${CORABASE_USER_ROLE};
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cora TO ${CORABASE_USER_ROLE};
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${CORABASE_USER_ROLE};
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${CORABASE_USER_ROLE};
    `);

    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: TABLES.map(t => t.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(TABLES);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const realtime = new RealtimeService(orm, registry);
    jest.spyOn(realtime, "notifyUpdate").mockImplementation(async (path, id, row) => { notified.push({ path, id, row }); });
    const history = new HistoryService(orm);
    jest.spyOn(history, "assertRecordable").mockImplementation(() => undefined);
    jest.spyOn(history, "recordHistory").mockImplementation(async ({ id, action, values }) => { recorded.push({ id, action, values }); });
    driver = new PostgresBackendDriver(orm, realtime, registry, undefined, undefined, history);
    driver.rlsUserRole = CORABASE_USER_ROLE;

    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/api/data/*", async (c, next) => {
        c.set("user", caller);
        c.set("driver", await driver.withAuth(caller));
        await next();
    });
    app.route("/api/data", new RestApiGenerator({ descriptors: TABLES.map(t => t.descriptor) }, driver).generateRoutes());
});

afterEach(async () => {
    await db.close();
});

describe("a table its caller may add rows to and not read", () => {
    it("takes a row under return=minimal, and still reads as empty", async () => {
        const response = await post("feedback", { userId: "u1", body: "hi" }, MINIMAL);
        expect(response.status).toBe(204);
        expect(await response.text()).toBe("");
        expect(await stored("feedback")).toEqual([{ id: expect.stringMatching(UUID), user_id: "u1", body: "hi" }]);

        const list = await (await app.request("/api/data/feedback")).json() as { data: unknown[] };
        expect(list.data).toEqual([]);
        const [{ id }] = await stored("feedback");
        expect((await app.request(`/api/data/feedback/${String(id)}`)).status).toBe(404);
    });

    it("refuses the default form, saying the row cannot be read back and what to send", async () => {
        const response = await post("feedback", { userId: "u1", body: "hi" });
        expect(response.status).toBe(403);
        const error = await errorOf(response);
        expect(error.code).toBe("WRITE_DENIED");
        expect(error.message).toMatch(/read .*back/);
        expect(error.message).toContain("return=minimal");
        expect(await stored("feedback")).toEqual([]);
    });

    it("refuses a row owned by somebody else in either form", async () => {
        for (const headers of [{}, MINIMAL]) {
            const response = await post("feedback", { userId: "victim", body: "forged" }, headers);
            expect(response.status).toBe(403);
            expect((await errorOf(response)).code).toBe("WRITE_DENIED");
        }
        // Asked not to read the row back, the insert rule is all that can have refused.
        const error = await errorOf(await post("feedback", { userId: "victim", body: "forged" }, MINIMAL));
        expect(error.message).not.toContain("return=minimal");
        expect(await stored("feedback")).toEqual([]);
        expect(notified).toEqual([]);
    });

    it("answers a bulk insert with the keys only", async () => {
        const rows = [{ userId: "u1", body: "a" }, { userId: "u1", body: "b" }, { userId: "u1", body: "c" }];
        const response = await post("feedback/bulk", { rows }, MINIMAL);
        expect(response.status).toBe(200);
        const answer = await response.json() as { data: unknown[]; meta: unknown };
        const inDatabase = await stored("feedback");
        expect(inDatabase.map(row => row.body)).toEqual(["a", "b", "c"]);
        expect(answer).toEqual({ data: inDatabase.map(row => row.id), meta: { written: 3 } });
        expect(notified.map(({ id, row }) => ({ id, row }))).toEqual(inDatabase.map(({ id }) => ({ id, row: { id } })));
    });

    it("refuses a bulk insert whole when one row is forged, naming it, and in the default form", async () => {
        const rows = [{ userId: "u1", body: "a" }, { userId: "victim", body: "b" }];
        const forged = await post("feedback/bulk", { rows }, MINIMAL);
        expect(forged.status).toBe(403);
        expect((await errorOf(forged)).message).toContain("Row 1 of 2");

        const returned = await post("feedback/bulk", { rows: [rows[0], rows[0]] });
        expect(returned.status).toBe(403);
        expect((await errorOf(returned)).message).toMatch(/read .*back/);
        expect(await stored("feedback")).toEqual([]);
    });

    it("takes creates in a batch, a later one naming the first's key", async () => {
        const response = await post("_batch", { operations: [
            { op: "create", table: "feedback", values: { userId: "u1", body: "first" }, ref: "first" },
            { op: "create", table: "messages", values: { userId: "u1", body: "second", note: { $ref: "first.id" } } }
        ] }, MINIMAL);
        expect(response.status).toBe(200);
        const [first] = await stored("feedback");
        const [second] = await stored("messages");
        expect(second.note).toBe(first.id);
        expect(await response.json()).toMatchObject({ data: [first.id, second.id] });
    });

    it("hands hooks and history the row as written, and the caller and subscribers its key", async () => {
        const response = await post("messages", { userId: "u1", body: "hi", rating: "1.239", tags: ["a", { b: 1 }] }, MINIMAL);
        expect(response.status).toBe(204);
        const [row] = await stored("messages");
        const values = {
            userId: "u1", body: "hi", rating: expect.anything(), tags: ["a", { b: 1 }], note: null, status: "new", createdAt: expect.anything()
        };
        expect(hooked).toEqual([
            { hook: "afterSave", id: String(row.id), values: { ...values, id: row.id } },
            { hook: "afterCommit", id: String(row.id), values: { ...values, id: row.id } }
        ]);
        // As the column stores it, not as it was sent.
        expect(Number(hooked[0].values.rating)).toBe(1.24);
        expect(new Date(String(hooked[0].values.createdAt)).getTime()).toBe((row.created_at as Date).getTime());
        expect(recorded).toEqual([{ id: String(row.id), action: "create", values: hooked[0].values }]);
        expect(notified).toEqual([{ path: "messages", id: String(row.id), row: { id: row.id } }]);
    });

    it("gives the hooks what they get when the row can be read", async () => {
        const body = { userId: "u1", body: "hi", rating: "1.239", tags: ["a", { b: 1 }] };
        await post("messages", body, MINIMAL);
        const unread = hooked[0].values;
        hooked = [];
        await db.exec("CREATE POLICY readable ON messages FOR SELECT USING (true)");
        await post("messages", body, MINIMAL);
        const read = hooked[0].values;
        // All but the generated column, which only the stored row holds.
        const { loud, ...rest } = read;
        expect(loud).toBe("HI");
        const comparable = (row: Record<string, unknown>) => ({ ...row, id: typeof row.id, createdAt: typeof row.createdAt });
        expect(comparable(unread)).toEqual(comparable(rest));
        expect(Object.keys(unread)).toEqual(Object.keys(rest));
    });

    it("runs hooks per row of a bulk insert, and a refusing one undoes it all", async () => {
        const ok = await post("messages/bulk", { rows: [{ userId: "u1", body: "a" }, { userId: "u1", body: "b" }] }, MINIMAL);
        expect(ok.status).toBe(200);
        expect(hooked.filter(h => h.hook === "afterSave").map(h => h.values.body)).toEqual(["a", "b"]);
        expect((await ok.json() as { data: unknown[] }).data).toEqual((await stored("messages")).map(row => row.id));

        const refused = await post("messages/bulk", { rows: [{ userId: "u1", body: "c" }, { userId: "u1", body: "refuse" }] }, MINIMAL);
        expect(refused.ok).toBe(false);
        expect(await stored("messages")).toHaveLength(2);
    });

    it("lets a hook insert into such a table with returning: false", async () => {
        expect((await post("messages", { userId: "u1", body: "nested" }, MINIMAL)).status).toBe(204);
        expect((await stored("feedback")).map(row => row.body)).toEqual(["from a hook"]);
    });

    it("answers the in-process SDK with nothing", async () => {
        const data = (await driver.withAuth(caller)).data;
        if (!data) throw new Error("the scoped driver has no data client");
        expect(await data.table("feedback").create({ userId: "u1", body: "a" }, undefined, { returning: false })).toBeUndefined();
        expect(await data.table("feedback").createMany([{ userId: "u1", body: "b" }, { userId: "u1", body: "c" }], { returning: false })).toEqual([]);
        expect(await stored("feedback")).toHaveLength(3);
    });

    it("judges each row where the select rule reads the row", async () => {
        const hidden = await post("reviews", { userId: "u1" });
        expect(hidden.status).toBe(403);
        expect((await errorOf(hidden)).message).toContain("return=minimal");
        expect((await post("reviews", { userId: "u1" }, MINIMAL)).status).toBe(204);
        const readable = await post("reviews", { userId: "u1", published: true });
        expect(readable.status).toBe(201);
        expect(await readable.json()).toMatchObject({ userId: "u1", published: true });
    });

    it("keeps the key a caller chose, and still refuses a duplicate of it", async () => {
        const id = "0b7f0c3e-3f7a-4c39-9a52-2f0a6b1d8e11";
        expect((await post("feedback", { id, userId: "u1", body: "a" }, MINIMAL)).status).toBe(204);
        expect((await stored("feedback"))[0].id).toBe(id);
        expect((await post("feedback", { id, userId: "u1", body: "b" }, MINIMAL)).status).toBe(409);
    });
});

describe("a refused insert that leaves the owner out", () => {
    it("names the required column with no value, which the policy found empty", async () => {
        const response = await post("orders", { body: "two, please" });
        expect(response.status).toBe(403);
        const { code, message } = await errorOf(response);
        expect(code).toBe("WRITE_DENIED");
        expect(message).toContain('The row has no value for "userId", which is required.');
    });

    it("says nothing of the kind when every required column has one", async () => {
        const response = await post("orders", { userId: "u2", body: "for somebody else" });
        expect(response.status).toBe(403);
        expect((await errorOf(response)).message).not.toContain("has no value for");
        expect((await post("orders", { userId: "u1", body: "mine" })).status).toBe(201);
    });
});
