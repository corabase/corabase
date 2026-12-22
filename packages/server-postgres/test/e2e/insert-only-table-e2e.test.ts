/**
 * E2E: inserts into a table its caller may add to and not read, on a real pool.
 *
 * `test/insert-only-table.test.ts` holds the behaviour, over PGlite, where a
 * transaction is sent statement by statement. A pg pool's is pipelined: the
 * savepoint goes out in the batch of the insert it guards, and a last insert
 * carries the COMMIT. What this proves is that a refusal inside such a batch is
 * undone and the row then stored, committed, in the same transaction.
 *
 * Requires Docker.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { col, defineTable, type DataDriver } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { planSchema } from "../../src/schema/plan/plan-schema.js";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl.js";
import { readCatalogueSchema } from "../../src/schema/catalogue-schema.js";
import { RLS_BOOTSTRAP_SQL } from "../../src/schema/rls-bootstrap-sql.js";
import { CORABASE_USER_ROLE } from "../../src/security/rls-enforcement.js";
import { PostgresBackendDriver } from "../../src/PostgresBackendDriver.js";
import { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry.js";
import { RealtimeService } from "../../src/services/realtimeService.js";

const rls = [{ operation: "insert", ownerField: "userId" }] as const;
const columns = { id: col.serial().primaryKey(), userId: col.text().notNull(), body: col.text() };

let hooked: unknown[] = [];
const TABLES = compileSchema([
    defineTable("feedback", { columns, rls: [...rls] }),
    defineTable("messages", {
        columns, rls: [...rls],
        hooks: { afterSave: async ({ id, values }) => { hooked.push([id, values]); } }
    })
]);

describe("inserts into a table the caller may not read (E2E)", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let pool: pg.Pool;
    let user: DataDriver;

    const stored = async (table: string) => (await admin.query(`SELECT id, user_id, body FROM ${table} ORDER BY id`)).rows;

    beforeAll(async () => {
        container = await startPgContainer();
        for (let i = 0; ; i++) {
            try {
                admin = new pg.Client({ connectionString: container.connectionString });
                await admin.connect();
                break;
            } catch (e) {
                if (i >= 10) throw e;
                await new Promise(r => setTimeout(r, 1000));
            }
        }
        await admin.query(`CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN; CREATE ROLE cora_admin NOLOGIN;`);
        await admin.query(RLS_BOOTSTRAP_SQL);
        await admin.query(renderPostgresDdl(planSchema(TABLES, { databaseExtensions: [] }), {
            includePolicies: true, includeSearch: false, includeVector: false
        }));
        await admin.query(`
            GRANT USAGE ON SCHEMA public, cora TO ${CORABASE_USER_ROLE};
            GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cora TO ${CORABASE_USER_ROLE};
            GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${CORABASE_USER_ROLE};
            GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${CORABASE_USER_ROLE};
        `);

        pool = new pg.Pool({ connectionString: container.connectionString });
        const catalogue = await readCatalogueSchema({ client: admin, tables: TABLES.map(t => t.descriptor), defaultSchema: "public" });
        const registry = new PostgresTableRegistry();
        registry.registerTables(TABLES);
        for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
        const db = drizzle(pool, { schema: catalogue.tables });
        const driver = new PostgresBackendDriver(db, new RealtimeService(db, registry), registry);
        driver.rlsUserRole = CORABASE_USER_ROLE;
        user = await driver.withAuth({
            uid: "u1", displayName: null, email: null, photoURL: null, providerId: "test", isAnonymous: false, roles: []
        });
    }, 120_000);

    afterAll(async () => {
        if (pool) await pool.end().catch(() => {});
        if (admin) await admin.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 30_000);

    beforeEach(async () => {
        hooked = [];
        await admin.query("TRUNCATE feedback, messages");
    });

    it("stores one row, answered with its key", async () => {
        for (const path of ["feedback", "messages"]) {
            const row = await user.save({ path, values: { userId: "u1", body: "hi" }, status: "new", returning: false });
            expect(await stored(path)).toEqual([{ id: row.id, user_id: "u1", body: "hi" }]);
            expect(Object.keys(row)).toEqual(["id"]);
            if (path === "messages") expect(hooked).toEqual([[String(row.id), { id: row.id, userId: "u1", body: "hi" }]]);
        }
        expect(await user.fetchCollection({ path: "feedback" })).toEqual([]);
    });

    it("stores a batch, in order", async () => {
        for (const path of ["feedback", "messages"]) {
            const bodies = Array.from({ length: 1200 }, (_, i) => `row ${i}`).slice(0, path === "feedback" ? 1200 : 5);
            const rows = await user.saveMany!({ path, rows: bodies.map(body => ({ userId: "u1", body })), returning: false });
            const inDatabase = await stored(path);
            expect(inDatabase.map(row => row.body)).toEqual(bodies);
            expect(rows).toEqual(inDatabase.map(({ id }) => ({ id })));
        }
    });

    it("stores nothing for a forged owner, or when the row is asked for", async () => {
        const forged = { userId: "victim", body: "forged" };
        await expect(user.save({ path: "feedback", values: forged, status: "new", returning: false }))
            .rejects.toMatchObject({ statusCode: 403, code: "WRITE_DENIED" });
        await expect(user.saveMany!({ path: "feedback", rows: [{ userId: "u1", body: "ok" }, forged], returning: false }))
            .rejects.toMatchObject({ statusCode: 403, code: "WRITE_DENIED" });
        await expect(user.save({ path: "feedback", values: { userId: "u1", body: "ok" }, status: "new" }))
            .rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining("return=minimal") });
        expect(await stored("feedback")).toEqual([]);
        // The pool's connections are left usable.
        await user.save({ path: "feedback", values: { userId: "u1", body: "after" }, status: "new", returning: false });
        expect(await stored("feedback")).toHaveLength(1);
    });
});
