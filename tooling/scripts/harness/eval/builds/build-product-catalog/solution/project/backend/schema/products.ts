import { defineTable, col } from "@corabase/server/schema";

export const products = defineTable("products", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        sku: col.varchar({ length: 32 }).notNull().unique().transform({
            beforeSave: ({ value }) => value.trim().toUpperCase()
        }),
        name: col.text().notNull().validate({ min: 2, max: 120 }),
        price: col.numeric({ precision: 10, scale: 2 }).notNull().validate({ min: 0 }),
        costPrice: col.numeric({ precision: 10, scale: 2 }).access({ read: ["admin", "buyer"], write: ["admin", "buyer"] }),
        labels: col.text().array().notNull().default([]).validate({ maxItems: 5 }),
        status: col.enum(["draft", "active", "retired"]).notNull().default("draft")
    },
    rls: [
        { operation: "select", access: "public", condition: { status: "active" } },
        { operations: ["select", "insert", "update"], roles: ["buyer"] }
    ]
});
