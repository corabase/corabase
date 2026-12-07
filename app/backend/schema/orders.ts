import { defineTable, col, rel, sql } from "@corabase/server/schema";
import { orderItems } from "./order_items";
import { customers } from "./customers";

export const orders = defineTable("orders", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        order_number: col.text().notNull().unique().describe("Human-readable order identifier (e.g. ORD-2025-0042)"),
        customerId: col.uuid().notNull(),
        status: col.enum(["pending", "confirmed", "processing", "shipped", "delivered", "cancelled", "refunded"]).notNull().default("pending"),
        payment_status: col.enum(["unpaid", "paid", "partially_refunded", "refunded"]).notNull().default("unpaid"),
        subtotal: col.numeric().describe("Sum of all line items before tax and shipping"),
        tax_amount: col.numeric().default(0).describe("Tax amount"),
        shipping_cost: col.numeric().default(0).describe("Shipping cost"),
        discount_amount: col.numeric().default(0).describe("Total discount applied"),
        // Computed by Postgres on every write, so a raw UPDATE, a seed or psql
        // keeps it right too. The API refuses a value for it.
        total: col.numeric()
            .generatedAlwaysAs(sql`COALESCE(subtotal, 0) + COALESCE(tax_amount, 0) + COALESCE(shipping_cost, 0) - COALESCE(discount_amount, 0)`)
            .describe("Final order total (subtotal + tax + shipping - discount)"),
        currency: col.enum(["USD", "EUR", "GBP", "CAD", "AUD"]).default("USD"),
        shipping_address: col.text().describe("Delivery address for this order"),
        tracking_number: col.text().describe("Shipping carrier tracking number"),
        notes: col.text().describe("Internal notes (not visible to customer)"),
        order_date: col.timestamp({ withTimezone: true }).notNull(),
        shipped_date: col.timestamp({ withTimezone: true }),
        delivered_date: col.timestamp({ withTimezone: true }),
        created_at: col.timestamp({ withTimezone: true }).onCreateNow(),
        updated_at: col.timestamp({ withTimezone: true }).onUpdateNow(),
        __order: col.text().describe("Fractional index maintained by the Kanban board")
    },
    relations: {
        order_items: rel.hasMany(() => orderItems),
        customer: rel.belongsTo(() => customers)
    },
    rls: "inherit",
    history: true
});
// Mutually recursive by design; the reference is only dereferenced inside the
// `target: () =>` thunk below, so module init order never matters.
// fallow-ignore-next-line circular-dependency
