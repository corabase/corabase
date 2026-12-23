/**
 * A filter group on its way from the SDK to the server's compiler.
 *
 * `query-contract.property.test.ts` holds that no filtered *field* is lost, and
 * draws its values from a tame alphabet and never a group. A value with a line
 * break, an empty list before another condition and a last value ending in a
 * space each lost a condition here, and the request ran without it: a listing
 * answered every row, and `deleteWhere` deleted them.
 *
 * So this one is exact. Every group of every operator, nested, over the values
 * a text format trips on, arrives as it was written or is refused. The seed is
 * fixed: the suite asks the same questions on every run.
 */

import fc from "fast-check";
import { ALL_WHERE_FILTER_OPS, LIST_OPS, NULL_OPS, type FilterCondition, type FindParams, type LogicalCondition, type WhereFilterOp, col, defineTable } from "@corabase/types";
import { buildAggregateQueryString, buildQueryBody, buildQueryString, writeFilterBody } from "../../../client/src/transport";
import { parseQueryOptions, parseWriteFilter } from "../../src/api/rest/query-parser";
import { queryDictFromBody } from "../../src/api/rest/query-body";
import { ApiError } from "../../src/api/errors";
import { compileTables } from "../helpers/tables";

const RUNS = Number(process.env.FC_RUNS ?? 4000);
const SEED = 20261223;

function urlQueries(queryString: string): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [key, value] of new URLSearchParams(queryString.replace(/^\?/, "")).entries()) (out[key] ??= []).push(value);
    return out;
}

const columns = ["a", "b", "c_d"];
const { descriptors: [table] } = compileTables([
    defineTable("t", { columns: { a: col.text().primaryKey(), b: col.text(), c_d: col.text() }, rls: "admin-only" })
]);
const access = { table, lookup: () => undefined, viewer: undefined };

/** Pieces that mean something to the wire format, or to a regular expression, or to neither. */
const piece = fc.constantFrom(
    "(", ")", "\\", ",", ".", "\"", "'", " ", "\t", "\n", "\r", "\r\n", "\u2028", "\u2029", "\u0085", "\u000b", "\u00a0", "\ufeff",
    "a", "1", "null", "true", "é", "😀", "%", "_", ":", "[", "]", "{", "}",
    "in", "eq.", "neq.", "or(", "and(", "not(", "isnull", ".in.(", "(\\)", "\\)", "\\,", "()", ".eq.1"
);
const text = fc.array(piece, { maxLength: 5 }).map(parts => parts.join(""));
const scalar = fc.oneof({ weight: 6, arbitrary: text }, { weight: 1, arbitrary: fc.constantFrom("", " ", "\n", "null", "(\\)") },
    { weight: 1, arbitrary: fc.integer({ min: -99, max: 99 }) }, { weight: 1, arbitrary: fc.boolean() });

const leaf: fc.Arbitrary<FilterCondition> = fc.constantFrom<WhereFilterOp>(...ALL_WHERE_FILTER_OPS).chain(operator =>
    fc.constantFrom(...columns).chain(column => {
        if (NULL_OPS.has(operator)) return fc.constant({ column, operator, value: null });
        const list = fc.array(scalar, { maxLength: 3 });
        const value: fc.Arbitrary<unknown> = LIST_OPS.has(operator)
            ? list
            : fc.oneof({ weight: 5, arbitrary: scalar }, { weight: 1, arbitrary: list });
        return value.map(v => ({ column, operator, value: v }));
    }));

const group = (depth: number): fc.Arbitrary<LogicalCondition> => fc.record({
    type: fc.constantFrom<LogicalCondition["type"]>("and", "or", "not"),
    conditions: fc.array(depth > 0 ? fc.oneof({ weight: 3, arbitrary: leaf }, { weight: 1, arbitrary: group(depth - 1) }) : leaf, { minLength: 1, maxLength: 3 })
});

/** The wire carries no types: every value arrives as its text. */
const asText = (value: unknown): unknown => Array.isArray(value) ? value.map(asText) : value === null ? null : String(value);
const arrived = (condition: LogicalCondition | FilterCondition): unknown => "type" in condition
    ? { type: condition.type, conditions: condition.conditions.map(arrived) }
    : { column: condition.column, operator: condition.operator, value: asText(condition.value) };

const leaves = (condition: LogicalCondition | FilterCondition): FilterCondition[] =>
    "type" in condition ? condition.conditions.flatMap(leaves) : [condition];

/**
 * The one group the wire cannot carry: an empty list beside a list whose first
 * item is `)` alone or `)` before a comma. Both are written `(\)`.
 */
const tellsApart = (logical: LogicalCondition): boolean => {
    const lists = leaves(logical).map(condition => condition.value).filter(Array.isArray);
    return !(lists.some(list => list.length === 0) && lists.some(list => list[0] === ")"));
};

const doors: Record<string, (logical: LogicalCondition) => unknown> = {
    "a listing": logical => parseQueryOptions(urlQueries(buildQueryString({ logical }))).logical,
    "a listing in a body": logical => parseQueryOptions(queryDictFromBody(buildQueryBody({ logical }))).logical,
    "an aggregate": logical => parseQueryOptions(urlQueries(buildAggregateQueryString({ select: [{ fn: "count" }], logical }))).logical,
    "a filtered write": logical => parseWriteFilter(JSON.parse(JSON.stringify(writeFilterBody({ where: { a: ["!=", "x"] }, logical }))), access).logical
};

describe("a filter group, from the SDK to the compiler", () => {
    it.each(Object.entries(doors))("arrives whole through %s", (_, send) => {
        fc.assert(fc.property(group(2), logical => {
            if (!tellsApart(logical)) {
                // Never without the condition: as it was written, or refused.
                let got: unknown;
                try {
                    got = send(logical);
                } catch (error) {
                    expect(error).toBeInstanceOf(ApiError);
                    expect((error as ApiError).statusCode).toBe(400);
                    return;
                }
                expect(got).toEqual(arrived(logical));
                return;
            }
            expect(send(logical)).toEqual(arrived(logical));
        }), { numRuns: RUNS, seed: SEED });
    });

    it("arrives whole as a plain `?field=` condition", () => {
        fc.assert(fc.property(fc.array(leaf, { minLength: 1, maxLength: 3 }), conditions => {
            const byColumn = new Map(conditions.map(condition => [condition.column, condition]));
            const where: FindParams["where"] = Object.fromEntries([...byColumn].map(([column, { operator, value }]) => [column, [operator, value]]));
            expect(parseQueryOptions(urlQueries(buildQueryString({ where }))).where)
                .toEqual(Object.fromEntries([...byColumn].map(([column, { operator, value }]) => [column, [operator, asText(value)]])));
        }), { numRuns: RUNS, seed: SEED });
    });

    const c = (column: string, operator: WhereFilterOp, value: unknown): FilterCondition => ({ column, operator, value });
    it.each<[string, LogicalCondition]>([
        ["a line break", { type: "or", conditions: [c("a", "==", "two\nlines")] }],
        ["a carriage return", { type: "not", conditions: [c("a", "==", "two\rlines")] }],
        ["a line separator", { type: "and", conditions: [{ type: "or", conditions: [c("a", "==", "two\u2028lines")] }] }],
        ["an empty list before a condition", { type: "and", conditions: [c("a", "not-in", []), c("b", "==", "1")] }],
        ["two empty lists at two depths", { type: "and", conditions: [{ type: "or", conditions: [c("a", "in", []), c("b", "==", "1")] }, c("b", "not-in", []), c("a", "==", "2")] }],
        ["a list that starts with a parenthesis", { type: "and", conditions: [c("a", "in", [")", "x"]), c("b", "==", "1")] }],
        ["a space at the end of the last value", { type: "or", conditions: [c("b", "==", "9"), c("a", "==", "a ")] }],
        ["a line break at the end of the last value", { type: "or", conditions: [c("a", "==", "a\n")] }]
    ])("keeps %s", (_, logical) => {
        for (const send of Object.values(doors)) expect(send(logical)).toEqual(logical);
    });
});

describe("a condition that was sent and cannot be read", () => {
    const refusal = (run: () => unknown): string => {
        try {
            run();
        } catch (error) {
            if (error instanceof ApiError && error.statusCode === 400) return error.code ?? "";
            throw error;
        }
        return "answered";
    };

    it.each([
        ["an empty list beside a list that starts with a parenthesis", "(a.nin.(\\),b.in.(\\),x))"],
        ["a condition after a parenthesis that closes nothing", "(a.eq.x),b.eq.1)"],
        ["a condition after a parenthesis that is never closed", "(a.eq.(x,b.eq.1)"]
    ])("is refused in a group: %s", (_, group) => {
        expect(refusal(() => parseQueryOptions({ and: group }))).toBe("INVALID_LOGICAL_GROUP");
        expect(refusal(() => parseWriteFilter({ where: { a: ["!=", "x"] }, logical: `and${group}` }, access))).toBe("INVALID_LOGICAL_GROUP");
    });

    it("is refused when a filtered write's group holds none", () => {
        // `or(...ids.map(…))` over no ids: `where` alone takes every row the group was to choose among.
        expect(refusal(() => parseWriteFilter({ where: { a: ["!=", "x"] }, logical: "or()" }, access))).toBe("FILTER_REQUIRED");
    });

    it("matches no row when it is an empty list of values, as a list of two is an implicit `in`", () => {
        expect(parseQueryOptions({ where: "{\"a\":[]}" }).where).toEqual({ a: ["in", []] });
        expect(parseWriteFilter({ where: { a: [], b: ["==", 1] } }, access).filter).toEqual({ a: ["in", []], b: ["==", 1] });
    });

    it("still reads what an older client or a person writes", () => {
        expect(parseQueryOptions({ or: " ( a.eq.1,b.eq.Foo (bar)) " }).logical)
            .toEqual({ type: "or", conditions: [c("a", "1"), c("b", "Foo (bar)")] });
        expect(parseQueryOptions({ or: "a.eq.1,b.eq.2" }).logical).toEqual({ type: "or", conditions: [c("a", "1"), c("b", "2")] });
        expect(parseQueryOptions({ or: "(b.in.(1,2),a.eq.:))" }).logical)
            .toEqual({ type: "or", conditions: [{ column: "b", operator: "in", value: ["1", "2"] }, c("a", ":)")] });
        expect(parseQueryOptions({ or: "()" }).logical).toBeUndefined();
        expect(parseQueryOptions({ or: "" }).logical).toBeUndefined();
    });
    const c = (column: string, value: string): FilterCondition => ({ column, operator: "==", value });
});
