import { defineTable, col } from "@corabase/server/schema";

export const contacts = defineTable("contacts", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        name: col.text().notNull(),
        email: col.text().notNull().validate({ email: true }).transform({
            beforeSave: ({ value }) => value.toLowerCase()
        }),
        iban: col.text().transform({
            afterRead: ({ value, context }) => {
                const roles = context.user?.roles ?? [];
                return value && !roles.includes("finance") && !roles.includes("admin") ? `•••• ${value.slice(-4)}` : value;
            }
        }),
        riskScore: col.integer().private()
    },
    rls: [{ operations: ["select", "insert"], access: "registered" }, { operation: "update", roles: ["finance"] }]
});
