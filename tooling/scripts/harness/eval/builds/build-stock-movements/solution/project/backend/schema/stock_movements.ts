import { defineTable, col, rel } from "@corabase/server/schema";
import { CorabaseApiError } from "@corabase/types";
import { items } from "./items";

export const stockMovements = defineTable("stock_movements", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        itemId: col.uuid().notNull(),
        quantity: col.integer().notNull()
    },
    relations: { item: rel.belongsTo(() => items) },
    rls: [{ operations: ["select", "insert"], access: "authenticated" }],
    hooks: {
        beforeSave: async ({ values, status, context }) => {
            if (status === "existing") throw new CorabaseApiError("Stock movements are never edited", { status: 400, code: "IMMUTABLE" });
            const item = await context.data.table("items").findById(String(values.itemId));
            if (item && Number(item.onHand) + Number(values.quantity) < 0) {
                throw new CorabaseApiError("Not enough stock", { status: 409, code: "OUT_OF_STOCK" });
            }
            return values;
        },
        afterSave: async ({ values, context }) => {
            const item = await context.data.table("items").findById(String(values.itemId));
            if (item) await context.data.table("items").update(String(values.itemId), { onHand: Number(item.onHand) + Number(values.quantity) });
        },
        beforeDelete: () => false
    }
});
