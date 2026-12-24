import { describe, expect, test } from "@jest/globals";
import type { CollectionConfig } from "@corabase/cms-types";
import { saveImportedRows } from "../../src/data_import/utils/save_entities";
import { entityOf, foundRows, importAccessor, importClient } from "./import_accessor";

/**
 * An import into a table keyed on several columns.
 *
 * The export writes such a row's id as its key columns joined (`en:::1`). The
 * import sent it as an `id` column, which the table does not have: a file
 * exported from one database could not be imported into another one, and a file
 * with no `id` never found the rows it names.
 */

const translations: CollectionConfig = {
    slug: "translations",
    name: "Translations",
    properties: {
        locale: { type: "string", isId: "manual" },
        page: { type: "number", isId: "manual" },
        text: { type: "string" }
    }
};

function client(stored: Record<string, Record<string, unknown>>) {
    const created: unknown[] = [];
    const updated: unknown[] = [];
    const byId = async (id: string | number) => stored[id] && entityOf(id, "translations", stored[id]);
    const accessor = importAccessor({
        findById: byId,
        find: async () => foundRows(Object.entries(stored).map(([id, values]) => entityOf(id, "translations", values))),
        createMany: async (rows) => {
            created.push(...rows);
            return rows.map(row => entityOf("x", "translations", row));
        },
        updateMany: async (updates) => {
            updated.push(...updates);
            return updates.map(({ id, data }) => entityOf(id, "translations", data));
        }
    });
    return { created, updated, data: importClient(accessor) };
}

const row = { locale: "en", page: 1, text: "Hello" };

describe("a table keyed on several columns", () => {
    test("takes a new row by its columns, without the joined id", async () => {
        const { data, created } = client({});
        await saveImportedRows(data, "translations", [{ id: "en:::1", values: row }], { collection: translations });
        expect(created).toEqual([row]);
    });

    test.each([["with the joined id", "en:::1"], ["without one", undefined]])("updates the row it names, %s", async (_name, id) => {
        const { data, created, updated } = client({ "en:::1": { ...row, text: "Old" } });
        await saveImportedRows(data, "translations", [{ id, values: row }], { collection: translations });
        expect(created).toEqual([]);
        expect(updated).toEqual([{ id: "en:::1", data: { text: "Hello" } }]);
    });

    test("updates the row the joined id names, in a file without the key columns", async () => {
        const { data, created, updated } = client({ "en:::1": { ...row, text: "Old" } });
        await saveImportedRows(data, "translations", [{ id: "en:::1", values: { text: "Hello" } }], { collection: translations });
        expect(created).toEqual([]);
        expect(updated).toEqual([{ id: "en:::1", data: { text: "Hello" } }]);
    });
});
