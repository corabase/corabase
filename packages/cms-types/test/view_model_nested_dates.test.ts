import { buildCorabaseData, wrapAsAdminRowData } from "@corabase/cms-types";
import type { CollectionConfig } from "@corabase/cms-types";
import { buildSdkData } from "@corabase/common";
import type { DataDriver, FindParams } from "@corabase/types";
import { collectionAdminRowDataOptions, viewModelToWire } from "../src/data/collection_view_model";

/** The view model of what the wire serves: a date is a `Date` wherever it is declared. */

const shops: CollectionConfig = {
    slug: "shops",
    name: "Shops",
    properties: {
        id: { type: "string", isId: true },
        opens: { type: "date", columnType: "time" },
        closures: { type: "array", of: { type: "date" } },
        visits: { type: "array", of: { type: "map", properties: { at: { type: "date" }, by: { type: "string" } } } },
        slots: { type: "array", of: { type: "date", columnType: "time" } },
        blocks: { type: "array", oneOf: { properties: { due: { type: "date" }, note: { type: "string" } } } },
        tags: { type: "array", of: { type: "string" } }
    }
};
const at = "2024-01-01T10:00:00.000Z";
const row = {
    id: "1", opens: "09:30:00", closures: [at, null], visits: [{ at, by: "me" }], slots: ["09:30"],
    blocks: [{ type: "due", value: at }, { type: "note", value: at }], tags: ["a"]
};

function driverOf(served: Record<string, unknown>, saved: unknown[] = []): DataDriver {
    return {
        fetchCollection: async () => [served],
        fetchOne: async () => served,
        save: async (write: unknown) => { saved.push(write); return served; },
        delete: async () => undefined,
        checkUniqueField: async () => true
    };
}
const options = collectionAdminRowDataOptions(slug => slug === "shops" ? shops : undefined);

it("reads a time of day, and dates in lists, maps in lists and typed blocks", async () => {
    const { data: [entity] } = await buildCorabaseData(driverOf(row), options).table("shops").find();
    expect(entity.values).toEqual({
        id: "1",
        opens: new Date("1970-01-01T09:30:00Z"),
        closures: [new Date(at), null],
        visits: [{ at: new Date(at), by: "me" }],
        slots: [new Date("1970-01-01T09:30:00Z")],
        blocks: [{ type: "due", value: new Date(at) }, { type: "note", value: at }],
        tags: ["a"]
    });
    // Nothing to convert: the very list that was served.
    expect(entity.values.tags).toBe(row.tags);
});

it("a source with no precondition check refuses ifMatch instead of writing unchecked", async () => {
    const saved: unknown[] = [];
    const table = buildCorabaseData(driverOf(row, saved), options).table("shops");
    await expect(table.update("1", { tags: ["b"] }, { ifMatch: "stale" })).rejects.toMatchObject({ code: "UNSUPPORTED_OPTION" });
    expect(saved).toEqual([]);
});

it("search(…, { explain }) reaches the client", async () => {
    const asked: unknown[] = [];
    const inner = buildSdkData(driverOf(row));
    const sdk = {
        table: (slug: string) => ({
            ...inner.table(slug),
            find: async (params?: FindParams) => { asked.push(params); return { data: [], meta: { total: 0, limit: 50, offset: 0, hasMore: false } }; }
        })
    };
    await wrapAsAdminRowData(sdk, options).table("shops").search?.("x", { explain: true }).find();
    expect(asked).toEqual([expect.objectContaining({ searchString: "x", searchExplain: true })]);
});

it("a date in a document goes back as it was stored unless it was changed", async () => {
    const stored = { closures: ["2026-01-01", "2026-01-02T03:04:05.123456+02:00"], slots: ["09:30"], visits: [{ at: "2026-01-01", by: "me" }] };
    const { data: [entity] } = await buildCorabaseData(driverOf({ id: "1", ...stored }), options).table("shops").find();
    const { closures, slots, visits } = entity.values;
    expect(viewModelToWire({ closures, slots, visits }, shops.properties)).toEqual(stored);
    if (!Array.isArray(closures)) throw new Error("closures is not a list");
    expect(viewModelToWire({ closures: [new Date(at), closures[1]] }, shops.properties)).toEqual({ closures: [at, stored.closures[1]] });
});
