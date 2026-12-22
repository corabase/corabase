import { defineTable, col } from "@corabase/server/schema";

export const profiles = defineTable("profiles", {
    columns: {
        id: col.text().primaryKey(),
        displayName: col.text().notNull(),
        avatar: col.storage({ path: "avatars/", accept: ["image/png", "image/jpeg"], maxBytes: "1KB" }),
        gallery: col.storage({ path: "gallery/", accept: ["image/*"], maxBytes: "2KB" }).multiple()
    },
    rls: [{ operation: "all", ownerField: "id" }]
});
