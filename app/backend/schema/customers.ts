import { defineTable, col, rel, policy, sql } from "@corabase/server/schema";
import { orders } from "./orders";

/** An order that counts: anything but a cancelled one. */
const notCancelled = policy.compare(policy.field("status"), "neq", policy.literal("cancelled"));

export const customers = defineTable("customers", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        first_name: col.text().notNull(),
        last_name: col.text().notNull(),
        email: col.text().notNull().unique(),
        phone: col.text(),
        avatar: col.storage({ path: "customer_avatars/" }).describe("Customer profile picture"),
        company: col.text(),
        // Kept by Postgres: triggers on `orders` recompute both rollups on
        // every insert, update, delete or change of customer, and `is_vip`
        // follows `lifetime_value`. None of the three can be written.
        is_vip: col.boolean()
            .generatedAlwaysAs(sql`COALESCE(lifetime_value, 0) >= 1000`)
            .describe("Whether this customer has VIP status (spent >= $1000)"),
        lifetime_value: col.numeric()
            .rollup("orders", {
                sum: "total",
                // Paid or delivered, and not cancelled.
                where: policy.and(notCancelled, policy.or(
                    policy.compare(policy.field("payment_status"), "eq", policy.literal("paid")),
                    policy.compare(policy.field("status"), "eq", policy.literal("delivered"))
                ))
            })
            .describe("Total amount spent across all orders"),
        total_orders: col.numeric()
            .rollup("orders", { count: true, where: notCancelled })
            .describe("Number of orders placed"),
        shipping_address: col.text(),
        billing_address: col.text(),
        notes: col.text().describe("Internal notes about this customer"),
        created_at: col.timestamp({ withTimezone: true }).onCreateNow(),
        updated_at: col.timestamp({ withTimezone: true }).onUpdateNow()
    },
    relations: {
        orders: rel.hasMany(() => orders)
    },
    rls: "inherit",
    history: true
});
