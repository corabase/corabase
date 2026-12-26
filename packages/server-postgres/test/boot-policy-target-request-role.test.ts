/**
 * `rls.policyTarget: "requestRole"` on a boot, on every source.
 *
 * It ANDs `cora.is_request_role(current_user)` into every permissive policy.
 * The policies step made the helper functions only when `cora.roles()` was
 * missing, and on the default source the auth step had already made that one,
 * without `is_request_role`. So every CREATE POLICY failed, on every boot, and
 * the tables were withheld (503) until somebody ran `cora db push`.
 */
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { col, database, defineTable, resetDeclaredResources } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { unreadDriver } from "./helpers/spg-a-driver";

function drizzleOver(pg: PGlite) {
    const dialect = new PgDialect();
    const execute = async (query: SQL) => {
        const { sql: text, params } = dialect.sqlToQuery(query);
        return { rows: (await pg.query(text, params)).rows };
    };
    return {
        execute,
        transaction: async <T>(fn: (tx: { execute: typeof execute }) => Promise<T>): Promise<T> => {
            await pg.exec("BEGIN");
            try {
                const result = await fn({ execute });
                await pg.exec("COMMIT");
                return result;
            } catch (err) {
                await pg.exec("ROLLBACK");
                throw err;
            }
        }
    };
}

describe("a boot with rls.policyTarget: \"requestRole\"", () => {
    let pg: PGlite;

    beforeEach(async () => {
        pg = new PGlite();
        await pg.waitReady;
        await pg.exec(`
            CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
            CREATE TABLE public.notes (id serial PRIMARY KEY, body text);
        `);
    });

    afterEach(async () => {
        resetDeclaredResources();
        await pg.close();
    });

    const policies = async () => (await pg.query<{ policyname: string; qual: string | null }>(
        "SELECT policyname, qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notes'"
    )).rows;

    it("creates the policies on the default source, where auth made the other helpers first", async () => {
        for (const statement of RLS_BOOTSTRAP_STATEMENTS) await pg.exec(statement);
        database({ rls: { policyTarget: "requestRole" } });
        const tables = compileSchema([defineTable("notes", {
            columns: { id: col.serial().primaryKey(), body: col.text() },
            rls: [{ name: "readable", operation: "select", access: "public" }]
        })]);

        const db = drizzleOver(pg);
        const outcome = await createPostgresBootstrapper({ connection: db })
            .ensureTablePolicies!(tables, { driver: unreadDriver(), internals: { db } });

        expect(outcome.notApplied ?? []).toEqual([]);
        expect((await policies()).find(p => p.policyname === "readable")?.qual).toContain("is_request_role");
    });

    it("creates them on a second source that declares it when the default one does not", async () => {
        database();
        database("analytics", { rls: { policyTarget: "requestRole" } });
        const tables = compileSchema([defineTable("notes", {
            database: "analytics",
            columns: { id: col.serial().primaryKey(), body: col.text() },
            rls: [{ name: "readable", operation: "select", access: "public" }]
        })]);

        const db = drizzleOver(pg);
        const outcome = await createPostgresBootstrapper({ connection: db })
            .ensureTablePolicies!(tables, { driver: unreadDriver(), internals: { db } });

        expect(outcome.notApplied ?? []).toEqual([]);
        expect((await policies()).find(p => p.policyname === "readable")?.qual).toContain("is_request_role");
    });
});
