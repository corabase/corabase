import { defineTable, col } from "@corabase/server/schema";

export const tickets = defineTable("tickets", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        subject: col.text().notNull().validate({ min: 3, max: 120 }),
        body: col.text(),
        status: col.enum(["open", "pending", "closed"]).notNull().default("open"),
        requesterId: col.text().notNull().onCreateUser(),
        createdAt: col.timestamp({ withTimezone: true }).notNull().onCreateNow()
    },
    rls: [
        { operations: ["select", "insert"], ownerField: "requesterId" },
        { operations: ["select", "update"], roles: ["support"] }
    ]
});
