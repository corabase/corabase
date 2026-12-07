import { describe, expect, it } from "@jest/globals";
import { col, defineTable, policy } from "@corabase/types";
import type { TableCheck } from "@corabase/types";

import { compileTables } from "../src/schema/compile-tables";
import { maskValue } from "../src/table/column-mask";

/**
 * Compile refuses a mask or a table check it cannot honour, at definition
 * time, naming the table and the column.
 */

function compileError(build: () => unknown): string {
    try {
        build();
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected compile to refuse");
}

describe("declared masks", () => {
    it("compiles a mask on a text column into the descriptor", () => {
        const table = defineTable("customers", {
            columns: {
                id: col.serial().primaryKey(),
                email: col.text().access({ read: ["support"], mask: { kind: "email-domain" } })
            },
            rls: "admin-only"
        });
        const [compiled] = compileTables([table]);
        expect(compiled.columns.find(column => column.key === "email")?.access).toEqual({ read: ["support"], mask: { kind: "email-domain" } });
    });

    it("refuses a mask on a column that is not text", () => {
        const message = compileError(() => compileTables([
            defineTable("orders", {
                columns: {
                    id: col.serial().primaryKey(),
                    total: col.integer().access({ read: ["billing"], mask: { kind: "redact", value: "0" } })
                },
                rls: "admin-only"
            })
        ]));
        expect(message).toContain("total");
    });

    it("refuses a mask without `read`, and a bad `keep` or an empty `fill`", () => {
        expect(() => col.text().access({ mask: { kind: "email-domain" } })).toThrow(/read/);
        expect(() => col.text().access({ read: ["a"], mask: { kind: "last", keep: 0 } })).toThrow(/keep/);
        expect(() => col.text().access({ read: ["a"], mask: { kind: "last", keep: 4, fill: "" } })).toThrow(/fill/);
    });

    it("masks by code point, and serves null as null", () => {
        expect(maskValue({ kind: "last", keep: 4 }, "4111111111114242")).toBe("****4242");
        expect(maskValue({ kind: "first", keep: 1, fill: "…" }, "😀abc")).toBe("😀…");
        expect(maskValue({ kind: "email-domain" }, "ada@example.com")).toBe("***@example.com");
        expect(maskValue({ kind: "redact", value: "[hidden]" }, "x")).toBe("[hidden]");
        expect(maskValue({ kind: "last", keep: 4 }, null)).toBeNull();
    });
});

describe("table checks", () => {
    const build = (checks: TableCheck[]) => compileTables([
        defineTable("events", {
            columns: {
                id: col.serial().primaryKey(),
                startsAt: col.integer().notNull(),
                endsAt: col.integer().notNull()
            },
            checks,
            rls: "admin-only"
        })
    ]);

    it("compiles a cross-column check into the descriptor", () => {
        const condition = policy.compare(policy.field("endsAt"), "gte", policy.field("startsAt"));
        const [compiled] = build([{ name: "ends_after_start", condition, message: "Ends before it starts" }]);
        expect(compiled.checks).toEqual([{ name: "ends_after_start", condition, message: "Ends before it starts" }]);
    });

    it("refuses an unknown column, a bad name, a repeated name, and the caller's identity", () => {
        const ok = policy.compare(policy.field("endsAt"), "gte", policy.field("startsAt"));
        expect(compileError(() => build([{ name: "x", condition: policy.compare(policy.field("nope"), "gt", policy.literal(0)) }]))).toContain("nope");
        expect(compileError(() => build([{ name: "Bad-Name", condition: ok }]))).toContain("Bad-Name");
        expect(compileError(() => build([{ name: "a", condition: ok }, { name: "a", condition: ok }]))).toContain("repeats");
        expect(compileError(() => build([{ name: "mine", condition: policy.compare(policy.field("startsAt"), "eq", policy.authUid()) }]))).toContain("mine");
    });
});
