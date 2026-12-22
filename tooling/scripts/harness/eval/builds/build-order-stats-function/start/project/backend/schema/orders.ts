import { defineTable, col } from "@corabase/server/schema";

export const orders = defineTable("orders", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        customerId: col.text().notNull().onCreateUser(),
        status: col.enum(["open", "paid", "refunded"]).notNull().default("open"),
        total: col.integer().notNull()
    },
    rls: [{ operations: ["select", "insert"], ownerField: "customerId" }]
});
