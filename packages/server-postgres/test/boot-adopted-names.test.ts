/**
 * A table may be called what its first owner called it. The boot refused to
 * start on any name but letters, digits and underscores, after `cora schema
 * introspect` had written its file.
 */
import { PGlite } from "@electric-sql/pglite";
import { planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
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
