import { defineTable, col } from "@corabase/server/schema";

export const auditLogs = defineTable("audit_logs", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        action: col.text().notNull(),
        actorId: col.text().onCreateUser(),
        createdAt: col.timestamp({ withTimezone: true }).notNull().onCreateNow()
    },
    rls: [
        { operation: "select", roles: ["auditor"] },
        { operation: "select", ownerField: "actorId" },
        { operation: "insert", access: "registered" }
    ],
    hooks: {
        beforeSave: ({ values, status }) => {
            if (status === "existing") throw new Error("The audit log is append-only.");
            return values;
        },
        beforeDelete: () => false
    }
});
