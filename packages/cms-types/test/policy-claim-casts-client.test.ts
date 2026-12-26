/**
 * What the panel's view of a collection casts a claim to, held against the
 * view the backend compiles policies from: the same table, lifted and
 * compiled, must read a claim the same way.
 */
import { compileTables, policyTableFromDescriptor } from "@corabase/common";
import { collectionsToTableDefs, type LegacyCollectionConfig } from "@corabase/common/migrate";
import { policyTableFromCollection, type CollectionConfig } from "@corabase/cms-types";

const collection: CollectionConfig & LegacyCollectionConfig = {
    name: "Items",
    slug: "items",
    table: "items",
    schema: "crm",
    securityRules: [],
    properties: {
        id: { name: "ID", type: "string", isId: "uuid" },
        title: { name: "Title", type: "string" },
        status: { name: "Status", type: "string", enum: [{ id: "draft", label: "Draft" }] },
        workState: { name: "State", type: "string", enum: [{ id: "on", label: "On" }], columnName: "work_state" },
        price: { name: "Price", type: "number" },
        rank: { name: "Rank", type: "number", validation: { integer: true } },
        ratio: { name: "Ratio", type: "number", columnType: "real" },
        score: { name: "Score", type: "number", columnType: "double precision" },
        big: { name: "Big", type: "number", columnType: "bigint" },
        active: { name: "Active", type: "boolean" },
        createdAt: { name: "Created", type: "date" },
        day: { name: "Day", type: "date", columnType: "date" },
        opens: { name: "Opens", type: "date", columnType: "time" },
        meta: { name: "Meta", type: "map", properties: {} }
    }
};

it("casts a claim as the compiled table does, for every kind of property", () => {
    const panel = policyTableFromCollection(collection);
    expect(Object.fromEntries(Object.entries(panel.columns).map(([key, column]) => [key, column.claimCast]))).toEqual({
        id: "uuid",
        title: "text",
        status: { enum: { schema: "crm", name: "items_status" } },
        workState: { enum: { schema: "crm", name: "items_work_state" } },
        price: "numeric",
        rank: "bigint",
        ratio: "real",
        score: "double precision",
        big: "bigint",
        active: "boolean",
        createdAt: "timestamptz",
        day: "date",
        opens: "time",
        meta: "text"
    });
    const [compiled] = compileTables(collectionsToTableDefs([collection]).tables);
    expect(panel.columns).toEqual(policyTableFromDescriptor(compiled).columns);
});
