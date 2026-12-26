import { describe, expect, test } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { type CollectionConfig, type AdminRow, RowRelation } from "@corabase/cms-types";
import { saveImportedRows } from "../../src/data_import/utils/save_entities";
import { entityOf, foundRows, idsAskedFor, importAccessor, importClient } from "./import_accessor";

/**
 * Repricing by id: a CSV of `id,price` over products whose `name` is required.
 *
 * The import sends every batch as `POST /bulk` with `upsert: true`, and the
 * server judges each upsert row as a create, since it may insert — so the
 * file was refused with `Row 0: 'name' is required.` and nothing was written,
 * after the preview promised "entities with the same id will be overwritten".
 * A row whose id exists is an update of it: the given columns are written and
 * the rest keep their stored values.
 */

const products: CollectionConfig = {
    slug: "products",
    name: "Products",
    properties: {
        id: { type: "string", isId: "manual" },
        name: { type: "string", validation: { required: true } },
        price: { type: "number" }
    }
};

function makeClient(existing: Record<string, Record<string, unknown>>, beforeUpdate: () => void = () => undefined) {
    const stored = new Map(Object.entries(existing));
    const sent: { id: string | number, data: Record<string, unknown> }[] = [];
    const calls = { createMany: 0, updateMany: 0, find: 0 };
    const missingRequired = (row: Record<string, unknown>, rowIndex: number) => new CorabaseApiError(
        `Row ${rowIndex}: 'name' is required.`,
        {
            status: 400,
            code: "VALIDATION_CONSTRAINT",
            details: { violations: [{ field: "name", code: "required", message: "'name' is required." }] }
        });
    const storedEntity = (id: string) => entityOf(id, "products", stored.get(id));
    const accessor = importAccessor({
        async findById(id) {
            return stored.has(String(id)) ? storedEntity(String(id)) : undefined;
        },
        async find(params) {
            calls.find++;
            return foundRows(idsAskedFor(params).filter(id => stored.has(id)).map(storedEntity));
        },
        async createMany(rows, options) {
            calls.createMany++;
            // As the server does: an upsert row may insert, so `required` holds.
            rows.forEach((row, index) => {
                if (row.name === undefined || row.name === null) throw missingRequired(row, index);
            });
            expect(options?.upsert).toBe(true);
            rows.forEach(row => stored.set(String(row.id), { ...(stored.get(String(row.id)) ?? {}), ...row }));
            return rows.map(row => entityOf(String(row.id), "products", row));
        },
        async updateMany(updates) {
            calls.updateMany++;
            beforeUpdate();
            sent.push(...updates.map(({ id, data }) => ({ id, data: { ...data } })));
            updates.forEach(({ id }) => {
                if (!stored.has(String(id))) throw new CorabaseApiError("Not found", { status: 404 });
            });
            updates.forEach(({ id, data }) => stored.set(String(id), { ...stored.get(String(id)), ...data }));
            return updates.map(({ id, data }) => entityOf(id, "products", data));
        }
    });
    return { dataClient: importClient(accessor), stored, calls, sent };
}

const row = (id: string, values: Record<string, unknown>): Partial<AdminRow> => ({ id, path: "products", values });

describe("an import that updates existing rows with some of their columns", () => {
    test("updates the rows whose id exists, keeping the columns it does not carry", async () => {
        const { dataClient, stored } = makeClient({
            "p-1": { id: "p-1", name: "Lamp", price: 10 },
            "p-2": { id: "p-2", name: "Desk", price: 20 }
        });

        await saveImportedRows(dataClient, "products", [row("p-1", { price: 11 }), row("p-2", { price: 21 })], { collection: products });

        expect(stored.get("p-1")).toEqual({ id: "p-1", name: "Lamp", price: 11 });
        expect(stored.get("p-2")).toEqual({ id: "p-2", name: "Desk", price: 21 });
    });

    test("still creates the new rows of the same batch", async () => {
        const { dataClient, stored } = makeClient({ "p-1": { id: "p-1", name: "Lamp", price: 10 } });

        await saveImportedRows(dataClient, "products", [
            row("p-1", { price: 11 }),
            row("p-9", { name: "Chair", price: 5 })
        ], { collection: products });

        expect(stored.get("p-1")).toEqual({ id: "p-1", name: "Lamp", price: 11 });
        expect(stored.get("p-9")).toMatchObject({ name: "Chair", price: 5 });
    });

    test("a new row missing a required column is still refused, named by its row in the file", async () => {
        const { dataClient } = makeClient({ "p-1": { id: "p-1", name: "Lamp", price: 10 } });

        await expect(saveImportedRows(dataClient, "products", [
            row("p-1", { price: 11 }),
            row("p-9", { price: 5 })
        ], { collection: products })).rejects.toMatchObject({ message: "Row 2: 'name' is required.", failedRow: 1 });
    });

    test("a file of new rows costs a read and a write per batch, and no read without ids", async () => {
        const { dataClient, calls } = makeClient({});

        await saveImportedRows(dataClient, "products", [row("p-1", { name: "Lamp" }), row("p-2", { name: "Desk" })], { collection: products });

        expect(calls).toEqual({ createMany: 1, updateMany: 0, find: 1 });

        await saveImportedRows(dataClient, "products", [{ path: "products", values: { name: "Chair" } }], { collection: products });
        expect(calls).toEqual({ createMany: 2, updateMany: 0, find: 1 });
    });
});

/**
 * A file shows less than the database holds. Imported back unedited, it used to
 * write every value of every row as the file shows it: a date without its
 * microseconds, a map without the keys the schema does not name.
 */
describe("a file imported over the rows it came from", () => {
    const places: CollectionConfig = {
        slug: "places",
        name: "Places",
        properties: {
            id: { type: "string", isId: "manual" },
            name: { type: "string" },
            made: { type: "date" },
            author: { type: "relation" },
            tags: { type: "array", of: { type: "string" } },
            address: { type: "map", properties: { city: { type: "string" }, geo: { type: "map", properties: { area: { type: "string" } } } } }
        }
    };
    const before = {
        id: "a", name: "Rome", made: new Date("2024-05-05T10:00:00.123Z"), author: new RowRelation(7, "authors", { id: 7 }), tags: ["x", null],
        address: { city: "Rome", floor: 3, geo: { area: "south", code: "S" } }
    };

    test("writes nothing when nothing in it was edited", async () => {
        const { dataClient, stored, calls } = makeClient({ a: before });
        await saveImportedRows(dataClient, "places", [row("a", {
            name: "Rome", made: new Date("2024-05-05T10:00:00.123Z"), author: "7", tags: ["x", ""], address: { city: "Rome", geo: { area: "south" } }
        })], { collection: places, splitColumns: ["address.city", "address.geo.area"] });
        expect(calls).toEqual({ createMany: 0, updateMany: 0, find: 1 });
        expect(stored.get("a")).toBe(before);
    });

    test("writes the value that was edited, and a map with the keys the file has no column for", async () => {
        const { dataClient, sent } = makeClient({ a: before });
        await saveImportedRows(dataClient, "places", [row("a", {
            name: "Roma", made: new Date("2024-05-05T10:00:00.123Z"), author: 7, address: { city: "Rome", geo: { area: "north" } }
        })], { collection: places, splitColumns: ["address.city", "address.geo.area"] });
        expect(sent).toEqual([{ id: "a", data: { name: "Roma", address: { city: "Rome", floor: 3, geo: { area: "north", code: "S" } } } }]);
    });

    test("writes a map that arrives whole as it is in the file", async () => {
        const { dataClient, sent } = makeClient({ a: before });
        await saveImportedRows(dataClient, "places", [row("a", { address: { city: "Rome", floor: 4 } })], { collection: places });
        expect(sent).toEqual([{ id: "a", data: { address: { city: "Rome", floor: 4 } } }]);
    });

    test("a row the file has twice ends as the later one says", async () => {
        const { dataClient, stored } = makeClient({ a: before });
        await saveImportedRows(dataClient, "places", [row("a", { name: "Roma" }), row("a", { name: "Rome" })], { collection: places });
        expect(stored.get("a")).toMatchObject({ name: "Rome" });
    });

    test("a refused update is named by its row in the file", async () => {
        const { dataClient } = makeClient({ a: before, b: { ...before, id: "b" } }, () => { throw new Error("Row 0: too long."); });
        await expect(saveImportedRows(dataClient, "places", [row("a", { name: "Rome" }), row("b", { name: "Roma" })], { collection: places }))
            .rejects.toMatchObject({ message: "Row 2: too long.", failedRow: 1 });
    });
});
