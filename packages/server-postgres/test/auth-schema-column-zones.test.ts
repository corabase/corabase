/**
 * Every time column `auth-schema.ts` declares has the type the database has.
 *
 * `ensureAuthTablesExist` owns the DDL and `auth-schema.ts` only describes it,
 * so nothing but this test holds the two together. They had drifted: the DDL
 * made `TIMESTAMP WITH TIME ZONE` and the module said `timestamp`, and drizzle
 * reads a zone-less column as UTC whatever offset Postgres wrote after it. On a
 * database whose session zone is not UTC every such instant was wrong by the
 * offset. See `auth-times-session-zone.test.ts` for what that did.
 */
import { describe, expect, it, beforeAll, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { getTableColumns, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { createAuthSchema } from "../src/schema/auth-schema";

let pglite: PGlite;

beforeAll(async () => {
    pglite = new PGlite();
    await pglite.waitReady;
    await ensureAuthTablesExist(pgliteNodePg(pglite));
}, 60_000);

afterAll(async () => {
    await pglite.close();
});

describe("the time columns auth-schema.ts declares", () => {
    it("have the type ensureAuthTablesExist creates", async () => {
        const { rows } = await pglite.query<{ key: string; type: string }>(`
            SELECT c.relname || '.' || a.attname AS key, format_type(a.atttypid, a.atttypmod) AS type
              FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
             WHERE c.relnamespace = 'cora'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`);
        const created = new Map(rows.map(row => [row.key, row.type]));

        const declared: Record<string, string> = {};
        const inDatabase: Record<string, string | undefined> = {};
        for (const table of Object.values(createAuthSchema("cora"))) {
            if (!is(table, PgTable)) continue;
            for (const column of Object.values(getTableColumns(table))) {
                const key = `${getTableConfig(table).name}.${column.name}`;
                const type = created.get(key);
                // Either side calling it a time is enough: a time declared as text is the same drift.
                if (!column.getSQLType().startsWith("timestamp") && !type?.startsWith("timestamp")) continue;
                declared[key] = column.getSQLType();
                inDatabase[key] = type;
            }
        }

        expect(Object.keys(declared).length).toBeGreaterThan(20);
        expect(declared).toEqual(inDatabase);
    });
});
