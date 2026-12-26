import { describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";

import { generateOpenApiSpec } from "../src/api/openapi-generator";
import { compileSchemaDefs } from "../src/schema/load-schema";
import { openApiDocument } from "./helpers/server-b-g1-openapi";

/**
 * A table with `history: true` has two routes more, `GET …/{id}/history` and
 * `POST …/{id}/history/{historyId}/revert`, and the document named neither.
 */

const columns = { id: col.serial().primaryKey(), body: col.text() };
const tables = compileSchemaDefs([
    defineTable("pages", { columns, rls: "admin-only", history: true }),
    defineTable("notes", { columns, rls: "admin-only" })
]).descriptors;
const document = (served = tables) => openApiDocument(generateOpenApiSpec(served));
const spec = document();

/** The keys of a `RowHistoryEntry`, in its order. */
const ENTRY = ["id", "table_name", "entity_id", "action", "changed_fields", "values", "previous_values", "format", "updated_by", "updated_at"];

const LIST = "/data/pages/{id}/history";
const REVERT = "/data/pages/{id}/history/{historyId}/revert";

describe("the history routes in the document", () => {
    it("stand on the tables that keep one, and on no other", () => {
        expect(Object.keys(spec.paths).filter(path => path.includes("history"))).toEqual([LIST, REVERT]);
    });

    it("are left out where the entries are not kept: a table of another database", () => {
        const elsewhere = tables.map(table => ({ ...table, database: "analytics" }));
        expect(Object.keys(document(elsewhere).paths).filter(path => path.includes("history"))).toEqual([]);
    });

    it("page as the route pages: 20 at a time, 100 at most", () => {
        const parameters = spec.paths[LIST]?.get?.parameters ?? [];
        expect(parameters.map(parameter => parameter.name)).toEqual(["id", "limit", "offset"]);
        expect(parameters[1]?.schema).toMatchObject({ type: "integer", default: 20, minimum: 1, maximum: 100 });
    });

    it("answer the entries and the page, and the restored row", () => {
        const page = spec.paths[LIST]?.get?.responses?.["200"]?.content?.["application/json"]?.schema;
        const entry = page?.properties?.data?.items;
        expect(Object.keys(entry?.properties ?? {})).toEqual(ENTRY);
        expect(entry?.required).toEqual(ENTRY.filter(key => key !== "format"));
        expect(entry?.properties?.changed_fields).toMatchObject({ type: "array", nullable: true });
        expect(page?.required).toEqual(["data", "meta"]);
        const reverted = spec.paths[REVERT]?.post?.responses?.["200"]?.content?.["application/json"]?.schema;
        expect(reverted?.properties?.data).toEqual({ $ref: "#/components/schemas/Page" });
        expect(Object.keys(reverted?.properties?.meta?.properties ?? {})).toEqual(["reverted_from", "dropped_fields"]);
    });

    it("refuse as a read and as a write do", () => {
        expect(Object.keys(spec.paths[LIST]?.get?.responses ?? {})).toEqual(["200", "400", "401", "403", "404", "429", "500", "503"]);
        expect(Object.keys(spec.paths[REVERT]?.post?.responses ?? {})).toEqual(expect.arrayContaining(["404", "409", "504"]));
    });
});
