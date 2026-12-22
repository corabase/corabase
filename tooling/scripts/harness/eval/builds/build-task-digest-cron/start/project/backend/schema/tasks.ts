import { defineTable, col } from "@corabase/server/schema";

export const tasks = defineTable("tasks", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        title: col.text().notNull(),
        assigneeEmail: col.text(),
        done: col.boolean().notNull().default(false),
        dueDate: col.date()
    },
    rls: "admin-only"
});
