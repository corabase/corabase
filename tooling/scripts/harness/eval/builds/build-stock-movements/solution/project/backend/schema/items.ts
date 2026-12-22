import { defineTable, col } from "@corabase/server/schema";

export const items = defineTable("items", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        name: col.text().notNull(),
        onHand: col.integer().notNull().default(0).readOnly()
    },
    rls: [{ operations: ["select", "insert", "update"], access: "authenticated" }]
});
