/**
 * Bulk delete and bulk update take a filter, and the generated document said a
 * delete "takes ids rather than a filter" and required `ids` / `updates`, so a
 * generated client could not send one. It also said a replayed `PATCH` answers
 * no `ETag`, and it answers one.
 */
import { describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { generateOpenApiSpec } from "../src/api/openapi-generator";

type Json = Record<string, any>;

const events = defineTable("events", { columns: { id: col.integer().primaryKey(), title: col.text() }, rls: "admin-only" });
const spec = generateOpenApiSpec(compileSchema([events]).map(table => table.descriptor)) as Json;
const bodyOf = (operation: Json): Json => operation.requestBody.content["application/json"].schema;

describe("the bulk routes' bodies", () => {
    it("offer a delete by ids or by filter", () => {
        const operation = spec.paths["/data/events/bulk/delete"].post;
        const body = bodyOf(operation);
        expect(Object.keys(body.properties)).toEqual(["ids", "where", "logical"]);
        expect(body.required).toBeUndefined();
        expect(body.anyOf).toEqual([{ required: ["ids"] }, { required: ["where"] }, { required: ["logical"] }]);
        expect(operation.description).not.toMatch(/rather than a filter/);
    });

    it("offer an update by rows or by filter with one `data`", () => {
        const body = bodyOf(spec.paths["/data/events/bulk"].patch);
        expect(Object.keys(body.properties)).toEqual(["updates", "where", "logical", "data"]);
        expect(body.anyOf).toEqual([
            { required: ["updates"] }, { required: ["where", "data"] }, { required: ["logical", "data"] }
        ]);
        expect(body.properties.data).toEqual(body.properties.updates.items.properties.data);
    });
});

it("does not say a replayed update has no ETag", () => {
    const etag = spec.paths["/data/events/{id}"].patch.responses[200].headers.ETag;
    expect(etag.description).not.toMatch(/absent/i);
});
