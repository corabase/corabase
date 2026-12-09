/**
 * Introspection skips only the tables whose name starts with the literal
 * `rebase_` or `drizzle_`.
 *
 * `NOT LIKE 'rebase_%'` reads `_` as LIKE's one-character wildcard, so a
 * database with `rebaseline_metrics` or `rebased_commits` (or `drizzlers`)
 * had that table left out of `cora db pull` and of the runtime catalogue,
 * with no note. Both statements, on a real Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { introspectSchema } from "../src/schema/introspect-runtime";
import { TABLES_QUERY } from "../src/schema/introspect-db-queries";

let db: PGlite;

beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE TABLE rebaseline_metrics (id int PRIMARY KEY);
        CREATE TABLE rebased_commits (id int PRIMARY KEY);
        CREATE TABLE drizzlers (id int PRIMARY KEY);
        CREATE TABLE rebase_internal (id int PRIMARY KEY);
        CREATE TABLE drizzle_migrations (id int PRIMARY KEY);
    `);
});

afterAll(async () => { await db.close(); });

const KEPT = ["drizzlers", "rebased_commits", "rebaseline_metrics"];

describe("introspection's reserved prefixes", () => {
    it("the runtime reader lists every table but the literal rebase_ and drizzle_ ones", async () => {
        const schema = await introspectSchema({
            query: async <R>(text: string, values?: unknown[]) => ({ rows: (await db.query<R>(text, values)).rows })
        }, "public");
        expect([...schema.tablesMap.keys()].sort()).toEqual(KEPT);
    });

    it("the db pull reader does too", async () => {
        const { rows } = await db.query<{ table_name: string }>(TABLES_QUERY, ["public"]);
        expect(rows.map(row => row.table_name).sort()).toEqual(KEPT);
    });
});
