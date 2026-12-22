import { defineTable, col } from "@corabase/server/schema";

export const invitations = defineTable("invitations", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull(),
        status: col.enum(["pending", "accepted", "expired"]).notNull().default("pending"),
        expiresAt: col.timestamp({ withTimezone: true }).notNull()
    },
    rls: "admin-only"
});
