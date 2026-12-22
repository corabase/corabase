/**
 * `.rollup()`: what the builder records, what the compiler accepts and
 * refuses with the whole set of tables in view, and that the printer writes
 * back a chain that evaluates to the same definition.
 */
import { describe, expect, it } from "@jest/globals";
import { col, defineTable, policy, rel, sql } from "@corabase/types";
import type { AnyColumn, ColumnsShape } from "@corabase/types";

import { compileTables } from "../../src/schema/compile-tables";
import { SchemaDefinitionError } from "../../src/schema/errors";
import { printColumn } from "../../src/schema/print-table";
import { evaluateColumn } from "./print-eval";

function tables(rollups: ColumnsShape, childColumns: ColumnsShape = {}) {
    const customers = defineTable("customers", {
        columns: { id: col.uuid().primaryKey().defaultRandom(), ...rollups },
        relations: { orders: rel.hasMany(() => orders), owner: rel.belongsTo(() => orders, { localKey: "owner_id" }) },
        rls: "admin-only"
    });
    const orders = defineTable("orders", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            status: col.text(),
            total: col.numeric(),
            orderedAt: col.timestamp({ withTimezone: true }),
            secret: col.numeric().private(),
            margin: col.numeric().access({ read: ["finance"] }),
            ...childColumns
        },
        relations: { customer: rel.belongsTo(() => customers) },
        rls: "admin-only"
    });
    return [customers, orders];
}

const problemsOf = (rollups: ColumnsShape): string[] => {
    try {
        compileTables(tables(rollups));
        return [];
    } catch (error) {
        if (!(error instanceof SchemaDefinitionError)) throw error;
        return error.problems.map(p => p.message);
    }
};

describe(".rollup()", () => {
    it("records the aggregate, makes the column read-only and gives a count or a sum its 0 default", () => {
        const count = col.integer().notNull().rollup("orders", { count: true, where: { status: "paid" } });
        expect(count.def).toMatchObject({
            rollup: { relation: "orders", aggregate: "count", where: { status: "paid" } },
            readOnly: true,
            default: { kind: "literal", value: 0 }
        });
        expect(col.timestamp({ withTimezone: true }).rollup("orders", { max: "orderedAt" }).def.default).toBeUndefined();
    });

    it("refuses an authoring call that names no aggregate, or two", () => {
        const loose: unknown = { count: true, sum: "total" };
        expect(() => Reflect.apply(col.integer().rollup, col.integer(), ["orders", loose])).toThrow(/names 2 aggregates/);
        expect(() => Reflect.apply(col.integer().rollup, col.integer(), ["orders", {}])).toThrow(/names no aggregate/);
        expect(() => Reflect.apply(col.integer().rollup, col.integer(), ["", { count: true }])).toThrow(/key of a `hasMany` relation/);
    });

    it("compiles into the descriptor, read-only", () => {
        const [customers] = compileTables(tables({
            orderCount: col.integer().notNull().rollup("orders", { count: true }),
            spent: col.numeric().notNull().rollup("orders", { sum: "total", where: policy.compare(policy.field("status"), "neq", policy.literal("void")) }),
            lastAt: col.timestamp({ withTimezone: true }).rollup("orders", { max: "orderedAt" })
        }));
        expect(customers.columns.filter(c => c.rollup).map(c => [c.key, c.readOnly, c.rollup?.aggregate, c.default])).toEqual([
            ["orderCount", true, "count", { kind: "literal", value: 0 }],
            ["spent", true, "sum", { kind: "literal", value: 0 }],
            ["lastAt", true, "max", undefined]
        ]);
    });

    it("refuses what the database could not keep, naming what to write instead", () => {
        expect(problemsOf({ n: col.integer().rollup("nope", { count: true }) })).toEqual([
            expect.stringContaining("names no relation of the table. Its `hasMany` relations are \"orders\".")
        ]);
        expect(problemsOf({ n: col.integer().rollup("owner", { count: true }) })).toEqual([
            expect.stringContaining("\"owner\" is a `belongsTo`")
        ]);
        expect(problemsOf({ n: col.numeric().rollup("orders", { sum: "status" }) })).toEqual([
            expect.stringContaining("sums \"status\", which is not a number")
        ]);
        expect(problemsOf({ n: col.numeric().rollup("orders", { sum: "missing" }) })).toEqual([
            expect.stringContaining("aggregates \"missing\", which is no column of \"orders\"")
        ]);
        expect(problemsOf({ n: col.numeric().rollup("orders", { sum: "secret" }) })).toEqual([
            expect.stringContaining("a `.private()` column")
        ]);
        expect(problemsOf({ n: col.numeric().rollup("orders", { sum: "margin" }) })).toEqual([
            expect.stringContaining("which only some roles may read")
        ]);
        expect(problemsOf({ n: col.numeric().access({ read: ["finance"] }).rollup("orders", { sum: "margin" }) })).toEqual([]);
        expect(problemsOf({ n: col.text().rollup("orders", { count: true }) })).toEqual([
            expect.stringContaining("make the column a number")
        ]);
        expect(problemsOf({ n: col.timestamp({ withTimezone: true }).notNull().rollup("orders", { max: "orderedAt" }) })).toEqual([
            expect.stringContaining("cannot be `.notNull()`")
        ]);
        expect(problemsOf({ n: col.numeric().rollup("orders", { max: "orderedAt" }) })).toEqual([
            expect.stringContaining("a time column: give this column the same kind of type")
        ]);
        expect(problemsOf({ n: col.integer().default(3).rollup("orders", { count: true }) })).toEqual([
            expect.stringContaining("drop the column's own default")
        ]);
        expect(problemsOf({ n: col.integer().generatedAlwaysAs(sql`1`).rollup("orders", { count: true }) })).toEqual(expect.arrayContaining([
            expect.stringContaining("`.rollup(\"orders\", …)` and `.generatedAlwaysAs()` contradict each other")
        ]));
    });

    it("takes a `where` over the child's own columns only", () => {
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: { nope: "x" } }) })).toEqual([
            expect.stringContaining("`policy.field(\"nope\")` names no column of the child table")
        ]);
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: policy.compare(policy.field("status"), "eq", policy.authUid()) }) })).toEqual([
            expect.stringContaining("`authUid` depends on who is writing")
        ]);
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: policy.rolesOverlap(["admin"]) }) })).toEqual([
            expect.stringContaining("`rolesOverlap` depends on who is writing")
        ]);
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: policy.existsIn({ table: "customers", where: policy.true() }) }) })).toEqual([
            expect.stringContaining("`policy.existsIn` reads another table")
        ]);
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: policy.raw("{status} <> '$cora_rollup$'") }) })).toEqual([
            expect.stringContaining("raw SQL may not contain")
        ]);
        expect(problemsOf({ n: col.integer().rollup("orders", { count: true, where: policy.raw("{status} IS NOT NULL") }) })).toEqual([]);
    });

    it("prints a chain that evaluates to the same definition, its implied default and read-only left out", () => {
        const columns: AnyColumn[] = [
            col.integer().notNull().rollup("orders", { count: true }),
            col.numeric().notNull().rollup("orders", { sum: "total", where: { status: "paid" } }),
            col.timestamp({ withTimezone: true }).rollup("orders", { min: "orderedAt", where: policy.not(policy.compare(policy.field("status"), "eq", policy.literal("void"))) })
        ];
        expect(printColumn(columns[0].def)).toBe("col.integer().notNull().rollup(\"orders\", { count: true })");
        for (const column of columns) {
            const printed = printColumn(column.def);
            expect(printed).not.toContain(".default(");
            expect(printed).not.toContain(".readOnly()");
            expect(evaluateColumn(printed)).toEqual(column.def);
        }
    });
});
