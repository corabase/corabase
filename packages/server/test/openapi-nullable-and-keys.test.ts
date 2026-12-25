/**
 * What a client generated from the document may send and must expect: a
 * nullable column may be null, a create names every column nothing else fills,
 * and a row of a table keyed on two columns has both. Every served row with a
 * null in it failed its own schema.
 */
import { describe, expect, it } from "@jest/globals";
import { compileTables } from "@corabase/common";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { buildTableInputSchema, buildTableSchema, generateOpenApiSpec } from "../src/api/openapi-generator";
import { openApiDocument, schemaOf, type JsonSchema } from "./helpers/server-b-g1-openapi";

const people: AnyTableDef = defineTable("people", { columns: { id: col.integer().primaryKey(), name: col.text().notNull() }, rls: "admin-only" });
const lines: AnyTableDef = defineTable("lines", {
    columns: {
        order_id: col.integer().primaryKey(),
        sku: col.text().primaryKey(),
        qty: col.integer().notNull(),
        priority: col.integer().notNull().default(0),
        note: col.text(),
        size: col.enum(["s", "l"]),
        price: col.numeric({ precision: 10, scale: 2 }),
        day: col.date(),
        flags: col.text().array(),
        meta: col.jsonb(),
        spot: col.geopoint()
    },
    relations: { buyer: rel.belongsTo(() => people, { localKey: "buyer_id" }) },
    rls: "admin-only"
});
const [peopleTable, linesTable] = compileTables([people, lines]);
const lookup = (name: string) => [peopleTable, linesTable].find(table => table.slug === name);

const NULLABLE = ["note", "size", "price", "day", "flags", "spot", "buyerId"];

/** The columns a schema lets be null, as OpenAPI 3.0 spells it: `nullable`, and `null` among an enum's values. */
const nullableIn = (schema: JsonSchema): string[] => Object.entries(schema.properties ?? {})
    .filter(([, property]) => property.nullable === true && (property.enum === undefined || property.enum.includes(null)))
    .map(([key]) => key);

describe("a table's schemas in the OpenAPI document", () => {
    const row: JsonSchema = buildTableSchema(linesTable, new Set(), lookup);
    const create: JsonSchema = buildTableInputSchema(linesTable, lookup);

    it("say which columns may be null, in a row and in a write", () => {
        expect(nullableIn(row).sort()).toEqual([...NULLABLE, "buyer"].sort());
        expect(nullableIn(create).sort()).toEqual([...NULLABLE, "buyer"].sort());
        // Any JSON, `null` with it: the empty schema says so already.
        expect(row.properties).toHaveProperty("meta", {});
    });

    it("say that a row has every column of its key", () => {
        expect(row.required).toEqual(["order_id", "sku", "qty", "priority"]);
    });

    it("require on a create what nothing else fills: the whole key, and no column with a default", () => {
        expect(create.required).toEqual(["order_id", "sku", "qty"]);
        expect(buildTableInputSchema(peopleTable, lookup).required).toEqual(["id", "name"]);
    });

    it("require no key the database fills", () => {
        const [generated] = compileTables([defineTable("g", { columns: { id: col.uuid().primaryKey().defaultRandom(), name: col.text().notNull() }, rls: "admin-only" })]);
        expect(buildTableInputSchema(generated, lookup).required).toEqual(["name"]);
    });

    it("require nothing on an update", () => {
        const update: JsonSchema = schemaOf(openApiDocument(generateOpenApiSpec([peopleTable, linesTable])), "LineUpdate");
        expect(update.required).toBeUndefined();
        expect(update.properties?.note).toMatchObject({ type: "string", nullable: true });
    });
});
