/**
 * What every table's operations take and answer alike stands once in the
 * OpenAPI document, and each operation still reads as it did when it spelled
 * it out. 200 tables were 14 MB, nearly all of it the same list parameters.
 */
import { describe, expect, it } from "@jest/globals";
import { compileSchema } from "@corabase/common";
import { col, defineTable, type AnyTableDef } from "@corabase/types";
import { generateOpenApiSpec } from "../src/api/openapi-generator";
import { openApiDocument, operationOf, type OpenApiParameter } from "./helpers/server-b-g1-openapi";

const shop = (tables: number): AnyTableDef[] => Array.from({ length: tables }, (_, n) => defineTable(`shop_${n}`, {
    columns: { id: col.integer().primaryKey(), title: col.text(), price: col.integer(), sold_at: col.timestamp({ withTimezone: true }) },
    rls: "admin-only"
}));
const documentOf = (tables: AnyTableDef[]) => generateOpenApiSpec(compileSchema(tables).map(table => table.descriptor));
const textOf = (tables: AnyTableDef[]) => JSON.stringify(documentOf(tables));

describe("what the operations of a document share", () => {
    it("is written once, however many tables there are", () => {
        const text = textOf(shop(12));
        // Once as a query parameter, once as a property of a `POST …/query` body.
        expect(text.split("Keyset cursor: continue after").length - 1).toBe(2);
        expect(text.split("Filter by `title`").length - 1).toBe(2);
        expect(text.split("Authentication required or invalid token").length - 1).toBe(1);
    });

    it("leaves a table its own share, not the whole vocabulary again", () => {
        const perTable = (textOf(shop(30)).length - textOf(shop(10)).length) / 20;
        expect(perTable).toBeLessThan(25_000);
    });

    it("keeps apart two things of one name", () => {
        const doc = openApiDocument(documentOf([
            defineTable("a", { columns: { id: col.integer().primaryKey(), size: col.integer(), "unit price": col.integer() }, rls: "admin-only" }),
            defineTable("b", { columns: { id: col.integer().primaryKey(), size: col.text(), unit_price: col.integer() }, rls: "admin-only" })
        ]));
        const filter = (table: string, name: string): OpenApiParameter | undefined =>
            operationOf(doc, `/data/${table}`, "get").parameters?.find(parameter => parameter.name === name);
        expect([filter("a", "size")?.example, filter("b", "size")?.example]).toEqual(["gte.100", "eq.active"]);
        expect(filter("a", "unit price")).toBeDefined();
        expect(filter("b", "unit_price")).toBeDefined();
        expect(filter("b", "unit price")).toBeUndefined();
    });
});
