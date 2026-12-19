/**
 * Two declarations that derive one database name.
 *
 * A rollup's function and a CHECK constraint are named from the table and the
 * column (or the rule) joined with `_`, so `order_item.count` and
 * `order.item_count` are one function, and the column rule `quantity` +
 * `positive` and the table check `quantity_positive` are one constraint. The
 * second silently replaced the first: every write to the first rollup's child
 * table then failed inside the other rollup's body, and only one of the two
 * rules was enforced. Both are refused when the schema is planned.
 */
import { compileSchema } from "@corabase/common";
import { col, defineTable, policy, rel } from "@corabase/types";
import { planSchema } from "../src/schema/plan/plan-schema";
import { planTableCheckConstraints } from "../src/schema/plan/check-constraints";

describe("two rollups that derive one function name", () => {
    const note = defineTable("order_item_note", {
        columns: { id: col.integer().primaryKey(), orderItemId: col.integer() },
        relations: { item: rel.belongsTo(() => item, { localKey: "order_item_id" }) },
        rls: "admin-only"
    });
    const item = defineTable("order_item", {
        columns: { id: col.integer().primaryKey(), orderId: col.integer(), count: col.integer().notNull().rollup("notes", { count: true }) },
        relations: { order: rel.belongsTo(() => order), notes: rel.hasMany(() => note) },
        rls: "admin-only"
    });
    const order = defineTable("order", {
        columns: { id: col.integer().primaryKey(), item_count: col.integer().notNull().rollup("items", { count: true }) },
        relations: { items: rel.hasMany(() => item) },
        rls: "admin-only"
    });

    it("are refused, naming both columns", () => {
        expect(() => planSchema(compileSchema([note, item, order]), { databaseExtensions: [] }))
            .toThrow(/order\.item_count.*rollup_order_item_count.*order_item\.count/s);
    });
});

describe("two rules that derive one CHECK constraint name", () => {
    const descriptor = (def: Parameters<typeof compileSchema>[0][number]) => compileSchema([def])[0].descriptor;

    it("refuses a column rule and a table check under one name", () => {
        const lines = defineTable("lines", {
            columns: { id: col.integer().primaryKey(), quantity: col.integer().validate({ positive: true }), price: col.integer() },
            checks: [{ name: "quantity_positive", condition: policy.compare(policy.field("price"), "gt", policy.literal(0)) }],
            rls: "admin-only"
        });
        expect(() => planTableCheckConstraints(descriptor(lines))).toThrow(/lines_quantity_positive_check.*quantity.*quantity_positive/s);
    });

    it("refuses two column rules under one name", () => {
        const codes = defineTable("codes", {
            columns: { id: col.integer().primaryKey(), code: col.text().validate({ min: 2 }), code_min: col.text().validate({ length: 3 }) },
            rls: "admin-only"
        });
        expect(() => planTableCheckConstraints(descriptor(codes))).toThrow(/codes_code_min_length_check/);
    });

    it("plans rules whose names differ", () => {
        const lines = defineTable("lines", {
            columns: { id: col.integer().primaryKey(), quantity: col.integer().validate({ positive: true }), price: col.integer() },
            checks: [{ name: "price_set", condition: policy.compare(policy.field("price"), "gt", policy.literal(0)) }],
            rls: "admin-only"
        });
        expect(planTableCheckConstraints(descriptor(lines)).map(plan => plan.name)).toEqual(["lines_quantity_positive_check", "lines_price_set_check"]);
    });
});
