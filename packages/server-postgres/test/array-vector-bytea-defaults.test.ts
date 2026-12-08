/**
 * A default on an array, a vector or a `bytea` column reaches the database.
 *
 * `col.text().array().notNull().default([])` — the example in `col`'s own
 * documentation — planned `"tags" TEXT[] NOT NULL` with no DEFAULT: only the
 * driver applied the value, on its own creates. A raw INSERT (SQL editor, a
 * function, a trigger) then failed on NOT NULL, adding the column to a
 * populated table withheld NOT NULL and left every existing row NULL while
 * the types said `string[]`, and the warning told the author to give the
 * property the default it already had. The default is now written, and
 * introspection reads it back as the same `.default(...)`, so a push and a
 * boot after it plan nothing more.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable, type AnyTableDef, type AnyViewDef } from "@corabase/types";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { ensureTables, readExistingSchema, planTableSchemaEnsure } from "../src/schema/ensure-tables";
import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { generateSchemaModules } from "../src/schema/introspect-db-logic";
import { evaluateSchemaModules } from "./helpers/introspect-generation";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => {
        const result = await db.query<T>(statement, values);
        return { rows: result.rows };
    }
});

const ddlOf = (defs: readonly (AnyTableDef | AnyViewDef)[]): string =>
    renderPostgresDdl(planSchema(compileSchema(defs), { databaseExtensions: [] }), { includePolicies: false, includeSearch: false, includeVector: false });

const notes = defineTable("notes", {
    columns: {
        id: col.integer().primaryKey(),
        tags: col.text().array().notNull().default([]),
        labels: col.text().array().default(["a b", "say \"hi\"", "it's", "back\\slash", "NULL", ""]),
        scores: col.integer().array().notNull().default([1, -2, 3]),
        flags: col.boolean().array().default([true, false]),
        days: col.date().array().default(["2024-12-25"]),
        blob: col.bytea().default("\\xdeadbeef")
    },
    rls: "admin-only"
});

describe("an array or bytea `.default(...)` is a DDL DEFAULT", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterEach(async () => {
        await db.close();
    });

    it("is written into CREATE TABLE, and a raw INSERT gets every value", async () => {
        const ddl = ddlOf([notes]);
        expect(ddl).toContain("\"tags\" TEXT[] DEFAULT '{}' NOT NULL");
        await db.exec(ddl);
        await db.exec(`INSERT INTO "public"."notes" ("id") VALUES (1);`);
        const { rows } = await db.query<Record<string, unknown>>(
            `SELECT tags, labels, scores, flags, days::text[] AS days, encode(blob, 'hex') AS blob FROM "public"."notes";`
        );
        expect(rows[0]).toEqual({
            tags: [],
            labels: ["a b", "say \"hi\"", "it's", "back\\slash", "NULL", ""],
            scores: [1, -2, 3],
            flags: [true, false],
            days: ["2024-12-25"],
            blob: "deadbeef"
        });
    });

    it("gives a populated table's new NOT NULL array column its default, NOT NULL included", async () => {
        const before = defineTable("notes", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
        const first = await ensureTables(queryable(db), compileSchema([before]), undefined, { databaseExtensions: [] });
        expect(first.failures).toEqual([]);
        await db.exec(`INSERT INTO "public"."notes" ("id") VALUES (1);`);

        const second = await ensureTables(queryable(db), compileSchema([notes]), undefined, { databaseExtensions: [] });
        expect(second.failures).toEqual([]);
        expect(second.withheldConstraints).toEqual([]);
        const { rows } = await db.query<{ tags: string[]; nullable: string }>(
            `SELECT n.tags, c.is_nullable AS nullable FROM "public"."notes" n, information_schema.columns c ` +
            `WHERE c.table_name = 'notes' AND c.column_name = 'tags';`
        );
        expect(rows[0]).toEqual({ tags: [], nullable: "NO" });
    });

    it("plans nothing more on a second boot, and introspection reads the same defaults back", async () => {
        await db.exec(ddlOf([notes]));
        const boot = await ensureTables(queryable(db), compileSchema([notes]), undefined, { databaseExtensions: [] });
        expect(boot.actions.map(action => `${action.kind} ${action.target}`)).toEqual([]);

        const metadata = await readSchemaMetadata(queryable(db), "public");
        const [pulled] = evaluateSchemaModules(generateSchemaModules({ metadata }).tables.map(table => table.schemaModule));
        const defaultsOf = (defs: readonly (AnyTableDef | AnyViewDef)[]) =>
            Object.fromEntries(planSchema(compileSchema(defs), { databaseExtensions: [] }).tables[0].columns
                .map(column => [column.column, column.default]));
        expect(defaultsOf([pulled])).toEqual(defaultsOf([notes]));

        // And the pulled definitions plan nothing against the database they came from.
        const again = planTableSchemaEnsure(compileSchema([pulled]), await readExistingSchema(queryable(db), ["public"]));
        expect(again.actions.map(action => `${action.kind} ${action.target}`)).toEqual([]);
    });
});

describe("a vector `.default(...)`", () => {
    const embeddings = defineTable("embeddings", {
        columns: {
            id: col.integer().primaryKey(),
            v: col.vector({ dimensions: 3, index: false }).notNull().default([0.5, -1, 2])
        },
        rls: "admin-only"
    });

    it("is written as the vector literal", () => {
        const plan = planSchema(compileSchema([embeddings]), { databaseExtensions: ["vector"] });
        const column = plan.tables[0].columns.find(each => each.column === "v");
        expect(column?.default).toEqual({ kind: "literal", value: [0.5, -1, 2], sql: "'[0.5,-1,2]'" });
    });

    it("of the wrong length is no DEFAULT, and the withheld NOT NULL does not ask for a default the property has", () => {
        const wrong = defineTable("embeddings", {
            columns: { id: col.integer().primaryKey(), v: col.vector({ dimensions: 3, index: false }).notNull().default([1, 2]) },
            rls: "admin-only"
        });
        const existing = {
            tables: new Map([["public.embeddings", new Set(["id"])]]),
            enums: new Set<string>(),
            constraints: new Set<string>(),
            populatedTables: new Set(["public.embeddings"])
        };
        const plan = planTableSchemaEnsure(compileSchema([wrong]), existing, { databaseExtensions: ["vector"] });
        const withheld = plan.withheldConstraints.find(each => each.target === "public.embeddings.v");
        expect(withheld?.kind).toBe("not-null");
        expect(withheld?.remedy).not.toMatch(/give the property a default/);
        expect(withheld?.reason).toMatch(/default/);
    });
});
