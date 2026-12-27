/**
 * A database Corabase has run on, introspected into a new project: what the
 * columns were declared with comes back, and the files compile.
 */
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTables, planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
import { describeUnmappedTables } from "../src/schema/introspect-tables";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

/** What the boot would still do to the database, given the files introspection wrote. */
async function stillPlanned(): Promise<string[]> {
    const { compiled } = await introspectAndPlan(db);
    const { actions } = planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["public"]));
    return actions.filter(action => action.kind.includes("trigger") || action.target.includes("trigger")).map(action => `${action.kind} ${action.target}`);
}

describe("a column stamped on every update", () => {
    it("is printed as `.onUpdateNow()` whatever its name, and its trigger is not reported as left behind", async () => {
        const doc = defineTable("doc", {
            columns: {
                id: col.integer().primaryKey(),
                body: col.text(),
                createdAt: col.timestamp({ withTimezone: true }).onCreateNow(),
                touchedAt: col.timestamp({ withTimezone: true }).onUpdateNow(),
                lastSeen: col.timestamp("LastSeen", { withTimezone: true }).onUpdateNow()
            },
            rls: "admin-only"
        });
        await ensureTables(queryable(db), compileSchema([doc]));

        const { file, generation } = await introspectAndPlan(db);
        expect(file("doc")).toMatch(/createdAt: .*\.onCreateNow\(\)/);
        expect(file("doc")).toMatch(/touchedAt: .*\.onUpdateNow\(\)/);
        expect(file("doc")).toMatch(/col\.timestamp\("LastSeen", .*\.onUpdateNow\(\)/);
        expect(generation.leftBehind).toEqual([]);
        expect(await stillPlanned()).toEqual([]);

        const [unmapped] = await describeUnmappedTables(queryable(db), "public", { mapped: new Set() });
        expect(unmapped.descriptor?.columns.filter(column => column.stamp?.on === "update").map(column => column.column)).toEqual(["touched_at", "LastSeen"]);
    });

    it("is not guessed from its name: the first push would add a trigger to a table another app writes", async () => {
        await db.exec("CREATE TABLE note (id int PRIMARY KEY, created_at timestamptz, updated_at timestamptz NOT NULL, \"updatedAt\" timestamptz DEFAULT now())");
        const { file, compiled } = await introspectAndPlan(db);
        expect(file("note")).toContain("nothing Corabase made stamps \"updated_at\" on update");
        const { actions } = planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["public"]));
        expect(actions.filter(action => !["enable-rls", "create-function"].includes(action.kind)).map(action => action.sql)).toEqual([]);
    });
});
