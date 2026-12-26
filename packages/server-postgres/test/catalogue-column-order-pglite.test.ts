/**
 * The columns of a table are read in the table's own order, at every boot.
 *
 * The query had no ORDER BY, so the plan chose: the same database served
 * `{ id, mid, alpha, zeta }` at one boot and `{ id, alpha, mid, zeta }` at the
 * next, after a vacuum. A row of the REST answers has its fields in this order.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { col, defineTable, defineView } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { readCatalogueSchema } from "../src/schema/catalogue-schema";

const items = defineTable("items", {
    columns: { alpha: col.text(), id: col.integer().primaryKey(), late: col.integer(), mid: col.integer(), zeta: col.text() },
    rls: "admin-only"
});
const pairs = defineTable("pairs", {
    columns: { a: col.integer().primaryKey(), b: col.text().primaryKey(), c: col.text() }, rls: "admin-only"
});
const recent = defineView("recent", {
    query: "SELECT zeta, alpha, id FROM items", columns: { alpha: col.text(), id: col.integer().primaryKey(), zeta: col.text() }
});
const stored = defineView("stored", {
    query: "SELECT mid, alpha, id FROM items", materialized: true,
    columns: { alpha: col.text(), id: col.integer().primaryKey(), mid: col.integer() }
});

let db: PGlite;
beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE TABLE items (id integer PRIMARY KEY, zeta text, gone text, alpha text, mid integer);
        ALTER TABLE items DROP COLUMN gone;
        ALTER TABLE items ADD COLUMN late integer;
        ALTER TABLE items ALTER COLUMN zeta SET NOT NULL;
        CREATE TABLE pairs (c text, b text, a integer, PRIMARY KEY (a, b));
        CREATE VIEW recent AS SELECT zeta, alpha, id FROM items;
        CREATE MATERIALIZED VIEW stored AS SELECT mid, alpha, id FROM items;`);
});
afterAll(() => db.close());

async function orders() {
    const { tables } = await readCatalogueSchema({
        client: { query: async <T>(text: string, values?: unknown[]) => ({ rows: (await db.query<T>(text, values)).rows }) },
        tables: compileSchema([items, pairs, recent, stored]).map(table => table.descriptor),
        defaultSchema: "public"
    });
    return {
        columns: Object.fromEntries(Object.entries(tables).map(([name, table]) => [name, Object.keys(getTableColumns(table)).join()])),
        key: getTableConfig(tables.pairs).primaryKeys[0].columns.map(column => column.name).join()
    };
}

describe("the order of a table's columns", () => {
    it.each([
        ["as the plan finds them", []],
        ["read whole", ["SET enable_indexscan = off", "SET enable_bitmapscan = off", "SET enable_nestloop = off"]],
        ["after a vacuum", ["RESET ALL", "VACUUM FULL pg_attribute", "ANALYZE"]]
    ])("is the table's own, %s", async (_when, first) => {
        for (const statement of first) await db.exec(statement);
        expect(await orders()).toEqual({
            columns: { items: "id,zeta,alpha,mid,late", pairs: "c,b,a", recent: "zeta,alpha,id", stored: "mid,alpha,id" },
            // What it has always been read as: the table's order, not the key's.
            key: "b,a"
        });
    });
});
