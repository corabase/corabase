import { describe, expect, it } from "@jest/globals";
import type { CollectionConfig } from "@corabase/cms-types";
import { saveImportedRows } from "../../src/data_import/utils/save_entities";
import { entityOf, importAccessor, importClient } from "./import_accessor";

/**
 * The default values of an import, and the rows it finds stored. A file of
 * `id,price` with the default "draft" for the status put every product it
 * repriced back to draft, with nothing on the screen or in the docs saying so.
 */

const collection: CollectionConfig = {
    slug: "products",
    name: "Products",
    properties: {
        price: { type: "number", name: "Price" },
        status: { type: "string", name: "Status" },
        size: { type: "map", name: "Size", properties: { w: { type: "number", name: "W" }, unit: { type: "string", name: "Unit" } } }
    }
};

function server(bulk: boolean) {
    const stored: Record<string, Record<string, unknown>> = {
        1: { price: 1, status: "live", size: { w: 1, unit: "in" } }
    };
    const accessor = importAccessor({
        find: async () => ({
            data: Object.entries(stored).map(([id, values]) => entityOf(id, "products", values)),
            meta: { total: 1, limit: 100, offset: 0, hasMore: false }
        }),
        create: async (values, id) => entityOf(id ?? "new", "products", stored[String(id)] = values),
        update: async (id, values) => entityOf(id, "products", Object.assign(stored[String(id)], values))
    });
    if (bulk) {
        accessor.createMany = async rows => rows.map(({ id, ...values }) =>
            entityOf(String(id), "products", stored[String(id)] = { ...stored[String(id)], ...values }));
        accessor.updateMany = async rows => rows.map(({ id, data }) => entityOf(id, "products", Object.assign(stored[String(id)], data)));
    }
    return { stored, client: importClient(accessor) };
}

describe.each([["in bulk", true], ["one by one", false]])("the default values of an import, %s", (_name, bulk) => {
    const defaultValues = { status: "draft", size: { unit: "cm" } };

    it("fill a new row, and leave a stored one as it is", async () => {
        const { stored, client } = server(bulk);
        await saveImportedRows(client, "products", [
            { id: "1", path: "products", values: { price: 5 } },
            { id: "2", path: "products", values: { price: 6, size: { w: 2 } } }
        ], { collection, defaultValues, splitColumns: ["size.w"] });
        expect(stored[1]).toEqual({ price: 5, status: "live", size: { w: 1, unit: "in" } });
        expect(stored[2]).toEqual({ price: 6, status: "draft", size: { w: 2, unit: "cm" } });
    });

    it("write what the file says, also where it is the default", async () => {
        const { stored, client } = server(bulk);
        await saveImportedRows(client, "products", [{ id: "1", path: "products", values: { status: "draft" } }], { collection, defaultValues });
        expect(stored[1].status).toBe("draft");
    });
});

it("a new row named twice in the file keeps what its first line said", async () => {
    const { stored, client } = server(true);
    await saveImportedRows(client, "products", [
        { id: "3", path: "products", values: { price: 1, status: "live" } },
        { id: "3", path: "products", values: { price: 2 } }
    ], { collection, defaultValues: { status: "draft" } });
    expect(stored[3]).toEqual({ price: 2, status: "live" });
});
