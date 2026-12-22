import { defineTable, col } from "@corabase/server/schema";

/** One uploaded file. `storageKey` is the object's key; `sharedWith` holds user ids. */
export const attachments = defineTable("attachments", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        storageKey: col.text().notNull().unique(),
        ownerId: col.text().notNull(),
        sharedWith: col.text().array().notNull().default([])
    },
    rls: [{ operation: "select", ownerField: "ownerId" }]
});
