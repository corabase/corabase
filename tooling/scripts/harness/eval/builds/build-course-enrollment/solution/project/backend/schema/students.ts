import { defineTable, col } from "@corabase/server/schema";

export const students = defineTable("students", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), name: col.text().notNull() },
    rls: [{ operation: "select", access: "authenticated" }]
});
