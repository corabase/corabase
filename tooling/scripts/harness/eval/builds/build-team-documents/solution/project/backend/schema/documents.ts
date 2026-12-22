import { defineTable, col } from "@corabase/server/schema";
import { policy } from "@corabase/types";

const memberOf = (...more: Parameters<typeof policy.and>) => policy.existsIn({
    table: "team_members",
    where: policy.and(
        policy.compare(policy.field("team_id"), "eq", policy.outerField("teamId")),
        policy.compare(policy.field("user_id"), "eq", policy.authUid()),
        ...more
    )
});

export const documents = defineTable("documents", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        teamId: col.uuid().notNull(),
        title: col.text().notNull(),
        confidential: col.boolean().notNull().default(false)
    },
    rls: [
        { operation: "select", condition: policy.and(policy.compare(policy.field("confidential"), "eq", policy.literal(false)), memberOf()) },
        { operations: ["select", "insert", "update", "delete"], condition: memberOf(policy.compare(policy.field("role"), "eq", policy.literal("manager"))) }
    ]
});
