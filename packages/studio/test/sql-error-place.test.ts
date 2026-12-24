import { describe, expect, it } from "@jest/globals";
import { describeSqlError } from "../src/utils/sql_error";

/** The console's error text: what Postgres said, the line it stopped at, and its hint. */
const line = (number: number) => `Line ${number}`;
const refusal = (details: unknown) => Object.assign(new Error("column \"nme\" does not exist"), { details });

describe("describeSqlError", () => {
    it("points at the place in the line, and adds the hint", () => {
        const ran = "select id,\n  nme\nfrom invoices";
        expect(describeSqlError(refusal({ position: 14, hint: "Perhaps you meant \"name\"." }), ran, ran, line)).toBe([
            "column \"nme\" does not exist",
            "Line 2:   nme",
            "          ^",
            "Perhaps you meant \"name\"."
        ].join("\n"));
    });

    it("counts lines in the editor when only a selection ran", () => {
        const buffer = "select 1;\n\nselect nme from invoices;";
        expect(describeSqlError(refusal({ position: 8 }), "select nme from invoices", buffer, line)).toContain("Line 3: select nme");
    });

    it("counts characters as Postgres does: an emoji is one", () => {
        const ran = "select '🎄🎄', nme";
        expect(describeSqlError(refusal({ position: 14 }), ran, ran, line).split("\n")[2].length).toBe("Line 1: ".length + 14);
    });

    it("cuts a very long line around the place", () => {
        const ran = `select ${"a, ".repeat(200)}nme from t`;
        const [, shown, caret] = describeSqlError(refusal({ position: 608 }), ran, ran, line).split("\n");
        expect(shown.length).toBeLessThan(100);
        expect(shown.slice(caret.length - 1)).toMatch(/^nme/);
    });

    it("is the message alone when the server says no more, or something else", () => {
        expect(describeSqlError(new Error("connection lost"), "select 1", "select 1", line)).toBe("connection lost");
        expect(describeSqlError(refusal({ position: "x" }), "select 1", "select 1", line)).toBe("column \"nme\" does not exist");
        expect(describeSqlError(refusal({ position: 900 }), "select 1", "select 1", line)).toBe("column \"nme\" does not exist");
        expect(describeSqlError("odd", "select 1", "select 1", line)).toBe("odd");
    });
});
