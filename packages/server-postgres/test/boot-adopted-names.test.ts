/**
 * A table may be called what its first owner called it. The boot refused to
 * start on any name but letters, digits and underscores, after `cora schema
 * introspect` had written its file.
 */
import { PGlite } from "@electric-sql/pglite";
import { generatePostgresDdl } from "../src/schema/generate-postgres-ddl-logic";
import { planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

it("boots on names with a space, a hyphen, a leading digit or an accent, and leaves out one it cannot say", async () => {
    const db = new PGlite();
    await db.exec(`
        CREATE TABLE "Customer Orders" (id int PRIMARY KEY); CREATE TABLE "order-items" (id int PRIMARY KEY); CREATE TABLE "2024_sales" (id int PRIMARY KEY);
        CREATE TABLE "über" (id int PRIMARY KEY); CREATE TABLE "a ""quoted"" one" (id int PRIMARY KEY);`);
    const { compiled, generation } = await introspectAndPlan(db);
    const existing = await readExistingSchema(queryable(db), ["public"]);
    expect(planTableSchemaEnsure(compiled, existing).actions.filter(action => action.kind.startsWith("create"))).toEqual([]);
    expect(generation.tables.map(table => table.table).sort()).toEqual(["2024_sales", "Customer Orders", "order-items", "über"]);
    expect(generation.failed).toMatchObject([{ table: `a "quoted" one`, reason: expect.stringContaining("Rename it") }]);
    await db.close();
});

it("builds a table whose columns have a quote, brackets, a dot or a percent sign in their names, and boots on it", async () => {
    const db = new PGlite();
    await db.exec(`
        CREATE TABLE makers (id int PRIMARY KEY);
        CREATE TABLE products (
            "id (nr.)" int PRIMARY KEY, "Größe (cm)" numeric NOT NULL, "e.mail" text UNIQUE, "100%" text, "say ""hi""" text NOT NULL DEFAULT 'x',
            "maker's ""id""" int REFERENCES makers (id)
        );
        CREATE INDEX "by ""hi""" ON products ("say ""hi""");`);
    const { compiled } = await introspectAndPlan(db);
    expect(planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["public"])).actions
        .filter(action => /column|create|key/.test(action.kind))).toEqual([]);

    // The same tables in an empty database: what push writes, and what a boot runs.
    for (const statements of [
        [generatePostgresDdl(compiled)],
        planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["other"])).actions.map(action => action.sql)
    ]) {
        const fresh = new PGlite();
        for (const statement of [...RLS_BOOTSTRAP_STATEMENTS, ...statements]) await fresh.exec(statement);
        const columns = "SELECT attname, attnotnull FROM pg_attribute WHERE attrelid = 'products'::regclass AND attnum > 0 ORDER BY 1";
        expect((await fresh.query(columns)).rows).toEqual((await db.query(columns)).rows);
        await fresh.close();
    }
    await db.close();
});
