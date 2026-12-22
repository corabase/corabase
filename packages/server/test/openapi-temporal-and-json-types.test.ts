/**
 * The generated document called `date` and `time` columns `date-time`, which
 * `2026-01-31` and `10:00:00` are not, and JSON with no declared shape an
 * object, when a list or a scalar is served and accepted. A client validating
 * against the document rejected the API's own answers.
 */
import { describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { generateOpenApiSpec } from "../src/api/openapi-generator";

type Json = Record<string, any>;

const events = defineTable("events", {
    columns: {
        id: col.integer().primaryKey(),
        day: col.date(),
        opens: col.time(),
        startsAt: col.timestamp({ withTimezone: true }),
        extra: col.jsonb(),
        closedDays: col.date().array()
    },
    rls: "admin-only"
});
const spec = generateOpenApiSpec(compileSchema([events]).map(table => table.descriptor)) as Json;

describe("a column's schema", () => {
    const columns: Json = Object.values(spec.components.schemas as Json).find((schema: Json) => schema.properties?.closedDays)!.properties;

    it("names the format each temporal column is served in", () => {
        expect(columns.startsAt).toMatchObject({ type: "string", format: "date-time" });
        expect(columns.day).toMatchObject({ type: "string", format: "date" });
        expect(columns.closedDays.items).toMatchObject({ type: "string", format: "date" });
        expect(columns.opens.type).toBe("string");
        expect(columns.opens.format).toBeUndefined();
        expect(columns.opens.description).toContain("HH:MM:SS");
    });

    it("gives JSON with no declared shape no type", () => {
        expect(columns.extra.type).toBeUndefined();
    });
});
