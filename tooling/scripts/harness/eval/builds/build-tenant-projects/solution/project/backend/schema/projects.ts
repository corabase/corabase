import { defineTable, col } from "@corabase/server/schema";

export const projects = defineTable("projects", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        workspaceId: col.text().notNull(),
        name: col.text().notNull()
    },
    tenant: { field: "workspaceId", from: { membership: { table: "workspace_members", userField: "userId", tenantField: "workspaceId" } } },
    rls: [{ operation: "all", access: "authenticated" }]
});
