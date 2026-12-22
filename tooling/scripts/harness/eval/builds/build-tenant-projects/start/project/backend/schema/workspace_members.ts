import { defineTable, col } from "@corabase/server/schema";

/** Who belongs to which workspace. A person may belong to several. */
export const workspaceMembers = defineTable("workspace_members", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        workspaceId: col.text().notNull(),
        userId: col.text().notNull()
    },
    rls: [{ operation: "select", ownerField: "userId" }]
});
