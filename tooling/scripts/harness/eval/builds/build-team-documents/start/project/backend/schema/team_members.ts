import { defineTable, col } from "@corabase/server/schema";

export const teamMembers = defineTable("team_members", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        teamId: col.uuid().notNull(),
        userId: col.text().notNull(),
        role: col.enum(["member", "manager"]).notNull().default("member")
    },
    rls: [{ operation: "select", ownerField: "userId" }]
});
