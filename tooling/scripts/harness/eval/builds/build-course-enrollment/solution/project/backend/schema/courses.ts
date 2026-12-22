import { defineTable, col, rel } from "@corabase/server/schema";
import { authors } from "./authors";
import { students } from "./students";

export const courses = defineTable("courses", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        title: col.text().notNull(),
        teacherId: col.integer().notNull()
    },
    relations: {
        teacher: rel.belongsTo(() => authors, { onDelete: "restrict" }),
        students: rel.manyToMany(() => students, { pivot: { grade: col.integer() } })
    },
    rls: [{ operation: "select", access: "authenticated" }]
});
