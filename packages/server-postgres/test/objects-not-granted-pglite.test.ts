/**
 * What a boot and `cora doctor` say is in the database, over a login that was
 * not granted everything: a server's own role beside the owner a migration runs
 * as, or a database shared with another application.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { DRIFT_CHECK_RELATIONS_SQL } from "../src/PostgresBootstrapper";
import { introspectSchema } from "../src/schema/introspect-runtime";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { readExistingSchema } from "../src/schema/ensure-tables";

let pg: PGlite;
const client = { query: async <R,>(text: string, values?: unknown[]) => ({ rows: (await pg.query<R>(text, values)).rows }) };

beforeEach(async () => {
    pg = new PGlite();
    await pg.exec(`
        CREATE ROLE owner; CREATE ROLE server; CREATE ROLE cora_user;
        GRANT CREATE ON SCHEMA public TO owner;
        SET ROLE owner;
        CREATE TABLE authors (id int PRIMARY KEY, name text NOT NULL DEFAULT 'x');
        CREATE TABLE books (id int PRIMARY KEY, author int REFERENCES authors (id));
        CREATE TABLE ledger (id int PRIMARY KEY);
        GRANT SELECT, INSERT, UPDATE, DELETE ON authors, books TO server, cora_user;
        GRANT SELECT ON ledger TO cora_user;
        RESET ROLE;
        SET ROLE server;
    `);
});
afterEach(async () => pg.close());

const ledger = defineTable("ledger", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });

describe("a login that owns nothing", () => {
    it("reads the foreign keys between the tables it serves", async () => {
        const { tablesMap } = await introspectSchema(client, "public");
        expect(tablesMap.get("books")?.fks).toEqual([
            expect.objectContaining({ column_name: "author", foreign_table_name: "authors", foreign_column_name: "id" })
        ]);
        // Not granted, so not served.
        expect(tablesMap.has("ledger")).toBe(false);
    });

    it("finds a table it was granted nothing on, instead of planning to create it", async () => {
        const existing = await readExistingSchema(client, ["public"]);
        expect([...existing.tables.keys()].sort()).toEqual(["public.authors", "public.books", "public.ledger"]);
        const drift = (await pg.query<{ table_name: string }>(DRIFT_CHECK_RELATIONS_SQL)).rows.map(row => row.table_name).sort();
        expect(drift).toEqual(["authors", "books", "ledger"]);
    });

    it("names a declared table the request role reaches with row-level security off, which it may not lock", async () => {
        const result = await ensureTablePolicies(client, compileSchema([ledger]));
        expect(result.skipped).toEqual([]);
        expect(result.unsecured.map(({ table }) => table)).toEqual(["public.ledger"]);
    });
});
