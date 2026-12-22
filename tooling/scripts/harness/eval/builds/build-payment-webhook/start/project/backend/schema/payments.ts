import { defineTable, col } from "@corabase/server/schema";

export const payments = defineTable("payments", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        eventId: col.text().notNull().unique(),
        amount: col.integer().notNull()
    },
    rls: "admin-only"
});
