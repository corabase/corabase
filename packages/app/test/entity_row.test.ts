/**
 * The row the admin hands app code for a record it holds as an `Entity` — an
 * entity action, a display resolver, an additional field, a form's context —
 * and the record a row it handed out stands for.
 */
import { describe, expect, it } from "@jest/globals";
import type { CollectionConfig, AdminRow } from "@corabase/cms-types";
import { RowRelation } from "@corabase/cms-types";
import { adminRowOfRow, idOfRow, rowOfAdminRow } from "../src/util/entity_row";

const people = {
    slug: "people",
    table: "people",
    name: "People",
    properties: { id: { type: "string", name: "Id", isId: true }, name: { type: "string", name: "Name" } }
} as CollectionConfig;

const tasks = {
    slug: "tasks",
    table: "tasks",
    name: "Tasks",
    properties: {
        id: { type: "string", name: "Id", isId: true },
        title: { type: "string", name: "Title" },
        due: { type: "date", name: "Due", columnType: "date" },
        assignee: { type: "relation", name: "Assignee", relation: { kind: "belongsTo", target: () => people, localKey: "assignee_id" } }
    }
} as CollectionConfig;

function task(): AdminRow {
    return {
        id: "t1",
        path: "tasks",
        values: {
            title: "Write the plan",
            due: new Date("2026-11-08"),
            assignee: new RowRelation("p2", "people", { id: "p2", path: "people", values: { id: "p2", name: "Ada" } })
        }
    };
}

describe("rowOfAdminRow", () => {
    it("is the row as the server sends it: its columns, an ISO date, a belongsTo as its foreign key and its loaded target", () => {
        expect(rowOfAdminRow(task(), tasks)).toEqual({
            title: "Write the plan",
            due: "2026-11-08",
            assigneeId: "p2",
            assignee: { id: "p2", name: "Ada" }
        });
    });

    it("is the same object for the same record, so a list or a hook dependency sees no change", () => {
        const entity = task();
        expect(rowOfAdminRow(entity, tasks)).toBe(rowOfAdminRow(entity, tasks));
        // A new version of the record is a new row.
        expect(rowOfAdminRow({ ...entity }, tasks)).not.toBe(rowOfAdminRow(entity, tasks));
    });

    it("converts again for another collection", () => {
        const entity = task();
        const bare = rowOfAdminRow(entity, undefined);
        expect(bare.due).toBe("2026-11-08T00:00:00.000Z");
        expect(rowOfAdminRow(entity, tasks)).not.toBe(bare);
    });

    it("keeps one row per collection, so two views of one record each keep theirs", () => {
        const entity = task();
        const inTasks = rowOfAdminRow(entity, tasks);
        const bare = rowOfAdminRow(entity, undefined);
        expect(rowOfAdminRow(entity, tasks)).toBe(inTasks);
        expect(rowOfAdminRow(entity, undefined)).toBe(bare);
    });

    it("hands a record that was not found no columns", () => {
        // A record that was not found carries no `values` at runtime, which
        // `AdminRow` requires. Build a valid record and take `values` away the way
        // malformed data arrives — at runtime, not by lying to the type checker.
        const missing: AdminRow = { id: "gone", path: "tasks", values: {} };
        Reflect.deleteProperty(missing, "values");
        expect(rowOfAdminRow(missing, tasks)).toEqual({});
    });
});

describe("adminRowOfRow", () => {
    it("gives back the record a row was made from, relation data and Date included", () => {
        const entity = task();
        expect(adminRowOfRow(rowOfAdminRow(entity, tasks), "t1", "tasks", tasks)).toBe(entity);
    });

    it("builds the record from a row it did not hand out", () => {
        const built = adminRowOfRow({ id: "t9", title: "Other", due: "2026-01-02", assigneeId: "p1" }, "t9", "tasks", tasks);
        expect(built.id).toBe("t9");
        expect(built.path).toBe("tasks");
        expect(built.values.title).toBe("Other");
        expect(built.values.due).toBeInstanceOf(Date);
    });

    it("keeps a row's values as they are without the collection's properties", () => {
        const row = { id: "x", name: "Ada" };
        expect(adminRowOfRow(row, "x", "people", undefined)).toEqual({ id: "x", path: "people", values: row });
    });
});

describe("idOfRow", () => {
    const orders = {
        slug: "orders",
        name: "Orders",
        properties: { id: { type: "number", name: "Id", isId: true }, title: { type: "string", name: "Title" } }
    } as CollectionConfig;
    const lines = {
        slug: "lines",
        name: "Lines",
        properties: {
            orderId: { type: "number", name: "Order", isId: true },
            sku: { type: "string", name: "SKU", isId: true }
        }
    } as CollectionConfig;

    it("is the record's key as a string, a composite one's parts joined", () => {
        expect(idOfRow({ id: 5, title: "Five" }, orders)).toBe("5");
        expect(idOfRow({ orderId: 5, sku: "A-1" }, lines)).toBe("5:::A-1");
    });

    it("is the admin's own id for a row it handed out", () => {
        const entity: AdminRow = { id: "5", path: "orders", values: { id: 5, title: "Five" } };
        expect(idOfRow(rowOfAdminRow(entity, orders), orders)).toBe("5");
    });

    it("is undefined for a row without its key", () => {
        expect(idOfRow({ title: "Nameless" }, orders)).toBeUndefined();
        expect(idOfRow({ orderId: 5 }, lines)).toBeUndefined();
    });

    it("is undefined for a key part that is null or empty", () => {
        expect(idOfRow({ orderId: 5, sku: "" }, lines)).toBeUndefined();
        expect(idOfRow({ orderId: null, sku: "A-1" }, lines)).toBeUndefined();
    });

    it("is the admin's id for a row it handed out whose values leave the key column out", () => {
        // The admin addresses the record by its own id; the row is only its columns.
        expect(idOfRow(rowOfAdminRow(task(), tasks), tasks)).toBe("t1");
    });

    it("is a row's own id, a number as a string, where the collection declares no key", () => {
        const keyless = { slug: "notes", name: "Notes", properties: { text: { type: "string", name: "Text" } } } as CollectionConfig;
        expect(idOfRow({ id: 7, text: "x" }, keyless)).toBe("7");
        expect(idOfRow({ id: 7 }, undefined)).toBe("7");
    });
});
