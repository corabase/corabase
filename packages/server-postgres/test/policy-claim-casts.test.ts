/**
 * A claim compared with a column of any type, or with a literal, run against
 * Postgres.
 *
 * A claim arrives as text. `policy.authClaim` promises to cast it to the type
 * of what it is compared with, and a claim that is no value of that type
 * denies. Uncast, `boolean = text` has no operator: `CREATE POLICY` failed,
 * and the table was left without its other policies too, the administrators'
 * among them.
 *
 * Every column kind is compared with a claim by every operator, on both sides,
 * and what a caller reads is held against what Postgres answers for the same
 * comparison with the value written as a literal of the column's type.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
    col, defineTable, pgEnum, policy,
    type AnyTableDef, type PolicyCompareOperator, type PolicyExpression, type RlsPosture, type SecurityRule
} from "@corabase/types";
import { compilePolicyExpression, evaluatePolicy } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { checkPolicyDrift, formatPolicyDrift } from "../src/security/policy-drift";
import { policyStand, runAs, type PolicyStand } from "./helpers/policy-stand";

const SQL_OPERATOR: Record<PolicyCompareOperator, string> = { eq: "=", neq: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };
const OPERATORS: readonly PolicyCompareOperator[] = ["eq", "neq", "lt", "lte", "gt", "gte"];
const SIDES = ["left", "right"] as const;
type Side = typeof SIDES[number];

const claimLevel = pgEnum("ClaimLevel", ["low", "high"]);

interface Case {
    /** The column's Postgres type, for the expected answer. */
    type: string;
    /** The values stored, one per row, as SQL text; a row with NULL is added to every table. */
    stored: string[];
    /** Claims that are values of the type. */
    claims: unknown[];
    /** Claims that are not: they deny, whatever the operator. */
    malformed: unknown[];
}

const NOWHERE_VALID = ["", null, "nonsense", "1; DROP TABLE x", { a: 1 }, [1]];

/** The column of each kind, as a table declares it. */
const COLUMNS = {
    text_c: col.text(),
    varchar_c: col.varchar({ length: 40 }),
    char_c: col.char({ length: 4 }),
    uuid_c: col.uuid(),
    enum_c: col.enum(["zulu", "alpha", "it's"]),
    named_c: claimLevel(),
    smallint_c: col.smallint(),
    integer_c: col.integer(),
    bigint_c: col.bigint({ mode: "number" }),
    real_c: col.real(),
    double_c: col.doublePrecision(),
    numeric_c: col.numeric({ precision: 10, scale: 2 }),
    boolean_c: col.boolean(),
    timestamptz_c: col.timestamp({ withTimezone: true }),
    timestamp_c: col.custom({ dataType: "timestamp without time zone" }),
    date_c: col.date(),
    time_c: col.time()
};
type Kind = keyof typeof COLUMNS;

const CASES: Record<Kind, Case> = {
    text_c: { type: "text", stored: ["a", "b", "5"], claims: ["a", "b", 5], malformed: ["", null] },
    varchar_c: { type: "varchar(40)", stored: ["a", "b"], claims: ["a"], malformed: ["", null] },
    char_c: { type: "char(4)", stored: ["ab", "cd"], claims: ["ab"], malformed: ["", null] },
    uuid_c: {
        type: "uuid",
        stored: ["0b0e7a2c-0000-4000-8000-000000000001", "0b0e7a2c-0000-4000-8000-000000000002"],
        claims: ["0B0E7A2C-0000-4000-8000-000000000001"],
        malformed: NOWHERE_VALID
    },
    // Declared out of alphabetical order: an enum compares by its labels' order.
    enum_c: { type: "\"public\".\"enum_c_enum_c\"", stored: ["zulu", "alpha", "it's"], claims: ["zulu", "alpha", "it's"], malformed: [...NOWHERE_VALID, "ZULU", " alpha"] },
    named_c: { type: "\"public\".\"ClaimLevel\"", stored: ["low", "high"], claims: ["low", "high"], malformed: NOWHERE_VALID },
    smallint_c: { type: "smallint", stored: ["1", "2", "-3"], claims: [2, "2", "-3"], malformed: [...NOWHERE_VALID, 1.5, true] },
    integer_c: { type: "integer", stored: ["1", "2", "-3"], claims: [2, "2", "-3", 5000000000], malformed: [...NOWHERE_VALID, 1.5, true] },
    bigint_c: { type: "bigint", stored: ["1", "5000000000"], claims: [1, 5000000000], malformed: [...NOWHERE_VALID, "99999999999999999999"] },
    real_c: { type: "real", stored: ["0.1", "1.5", "2"], claims: [0.1, "1.5", 2], malformed: [...NOWHERE_VALID, "NaN", "1e999", "9".repeat(60), `0.${"0".repeat(60)}1`] },
    double_c: { type: "double precision", stored: ["0.1", "1.5", "2", "-2.25"], claims: [0.1, "1.5", 2, -2.25], malformed: [...NOWHERE_VALID, "NaN", "1e999", "9".repeat(400), `0.${"0".repeat(400)}1`] },
    numeric_c: { type: "numeric", stored: ["0.10", "1.5", "2"], claims: [0.1, "1.50", 2], malformed: [...NOWHERE_VALID, "NaN"] },
    boolean_c: { type: "boolean", stored: ["true", "false"], claims: [true, false, "true", "false"], malformed: [...NOWHERE_VALID, 2] },
    timestamptz_c: {
        type: "timestamptz",
        stored: ["2024-01-31T10:00:00Z", "2024-02-29T00:00:00.123Z", "2024-03-01T00:00:00+02"],
        claims: ["2024-01-31T10:00:00Z", "2024-01-31T11:00:00+01:00", "2024-02-29 00:00:00.123+00", "2024-02-29T00:00:00.123Z"],
        malformed: [...NOWHERE_VALID, "2024-02-30T00:00:00Z", "2023-02-29T00:00:00Z", "2024-01-31T25:00:00Z", "0000-01-01T00:00:00Z", "2024-01-31T10:00:00+99:00", 1706695200, "infinity", "now"]
    },
    timestamp_c: {
        type: "timestamp",
        stored: ["2024-01-31 10:00:00", "2024-02-29 00:00:00"],
        claims: ["2024-01-31T10:00:00", "2024-02-29"],
        malformed: [...NOWHERE_VALID, "2024-02-30T00:00:00", "2024-01-31T25:00:00", 1706695200, "now"]
    },
    date_c: {
        type: "date",
        stored: ["2024-01-31", "2024-02-29", "2000-02-29"],
        claims: ["2024-01-31", "2024-02-29", "2000-02-29", "2023-12-31"],
        malformed: [...NOWHERE_VALID, "2024-02-30", "2023-02-29", "1900-02-29", "2024-04-31", "2024-13-01", "2024-00-10", "2024-01-00", "0000-01-01", "31/01/2024", "today", 20240131]
    },
    time_c: { type: "time", stored: ["09:30", "17:00:00.5"], claims: ["09:30", "09:30:00", "17:00:00.5"], malformed: [...NOWHERE_VALID, "25:00", "09:60", "09:30:61", "now"] }
};
const KINDS = Object.keys(COLUMNS).filter((kind): kind is Kind => kind in COLUMNS);

const { field, literal, authClaim, compare } = policy;
const comparison = (kind: Kind, op: PolicyCompareOperator, side: Side): PolicyExpression => side === "left"
    ? compare(field(kind), op, authClaim("c"))
    : compare(authClaim("c"), op, field(kind));

/** Rules as a table takes them: at least one. */
const someRules = ([first, ...rest]: SecurityRule[]): RlsPosture => [first, ...rest];

/** One rule per operator and side, each in force for the caller whose `case` claim names it. */
const rulesFor = (kind: Kind): SecurityRule[] => OPERATORS.flatMap(op => SIDES.map((side): SecurityRule => ({
    operation: "select",
    condition: policy.and(compare(authClaim("case"), "eq", literal(`${op}:${side}`)), comparison(kind, op, side))
})));

const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const claimText = (claim: unknown): string => typeof claim === "string" ? claim : JSON.stringify(claim);

/** Literals a claim is compared with, and the claims to try on each. */
const LITERALS: Record<string, { value: string | number | boolean; type: string; claims: unknown[]; malformed: unknown[] }> = {
    lit_text: { value: "5", type: "text", claims: ["5", 5, "10"], malformed: ["", null] },
    lit_int: { value: 5, type: "numeric", claims: [5, "5", 10, 4.5, -1], malformed: NOWHERE_VALID },
    lit_decimal: { value: -1.5, type: "numeric", claims: [-1.5, "-2", 0], malformed: NOWHERE_VALID },
    lit_true: { value: true, type: "boolean", claims: [true, "false"], malformed: [...NOWHERE_VALID, 5] },
    lit_false: { value: false, type: "boolean", claims: [false, "true"], malformed: NOWHERE_VALID }
};

describe("a claim in a policy", () => {
    let stand: PolicyStand;
    const ids = async (table: string, claims: Record<string, unknown>, roles = ["user"]): Promise<unknown[]> =>
        (await runAs(stand.db, { uid: "u1", roles, claims }, `SELECT id FROM ${table} ORDER BY id`)).map(row => row.id);

    beforeAll(async () => {
        const defs: AnyTableDef[] = KINDS.map(kind => defineTable(kind, {
            columns: { id: col.integer().primaryKey(), [kind]: COLUMNS[kind] },
            rls: someRules(rulesFor(kind))
        }));
        for (const [name, { value }] of Object.entries(LITERALS)) {
            defs.push(defineTable(name, {
                columns: { id: col.integer().primaryKey() },
                rls: someRules(OPERATORS.flatMap(op => SIDES.map((side): SecurityRule => ({
                    operation: "select",
                    condition: policy.and(
                        compare(authClaim("case"), "eq", literal(`${op}:${side}`)),
                        side === "left" ? compare(literal(value), op, authClaim("c")) : compare(authClaim("c"), op, literal(value))
                    )
                }))))
            }));
        }
        stand = await policyStand(defs);
        for (const kind of KINDS) {
            const rows = CASES[kind].stored.map((value, index) => `(${index + 1}, ${quote(value)})`);
            await stand.db.exec(`INSERT INTO ${kind} VALUES ${[...rows, "(99, NULL)"].join(", ")}`);
        }
        for (const name of Object.keys(LITERALS)) await stand.db.exec(`INSERT INTO ${name} VALUES (1)`);
    }, 120_000);
    afterAll(async () => { await stand?.db.close(); });

    it("compiles to policies Postgres creates, for every kind of column and literal", () => {
        expect(stand.result.failures).toEqual([]);
    });

    it.each(KINDS)("compared with a %s column admits the rows the typed comparison admits", async kind => {
        const { type, claims } = CASES[kind];
        for (const claim of claims) {
            for (const op of OPERATORS) {
                for (const side of SIDES) {
                    const value = `${quote(claimText(claim))}::${kind === "integer_c" || kind === "smallint_c" ? "bigint" : type}`;
                    const test = side === "left" ? `${kind} ${SQL_OPERATOR[op]} ${value}` : `${value} ${SQL_OPERATOR[op]} ${kind}`;
                    const expected = (await stand.db.query<{ id: number }>(`SELECT id FROM ${kind} WHERE ${test} ORDER BY id`)).rows.map(row => row.id);
                    expect([claim, op, side, await ids(kind, { case: `${op}:${side}`, c: claim })]).toEqual([claim, op, side, expected]);
                }
            }
        }
    }, 60_000);

    it.each(KINDS)("that is no value of a %s column's type denies, and raises nothing", async kind => {
        for (const claim of CASES[kind].malformed) {
            for (const op of OPERATORS) {
                expect([claim, op, await ids(kind, { case: `${op}:left`, c: claim })]).toEqual([claim, op, []]);
                expect([claim, op, await ids(kind, { case: `${op}:right`, c: claim })]).toEqual([claim, op, []]);
            }
        }
        expect(await ids(kind, { case: "neq:left" })).toEqual([]);
    }, 60_000);

    it.each(Object.keys(LITERALS))("compared with the literal of %s answers as the literal's type does", async name => {
        const { value, type, claims, malformed } = LITERALS[name];
        for (const op of OPERATORS) {
            for (const side of SIDES) {
                for (const claim of claims) {
                    const a = `${quote(claimText(claim))}::${type}`;
                    const b = `${quote(String(value))}::${type}`;
                    const test = side === "left" ? `${b} ${SQL_OPERATOR[op]} ${a}` : `${a} ${SQL_OPERATOR[op]} ${b}`;
                    const expected = (await stand.db.query<{ yes: boolean }>(`SELECT ${test} AS yes`)).rows[0].yes ? [1] : [];
                    expect([claim, op, side, await ids(name, { case: `${op}:${side}`, c: claim })]).toEqual([claim, op, side, expected]);
                }
                for (const claim of malformed) {
                    expect([claim, op, side, await ids(name, { case: `${op}:${side}`, c: claim })]).toEqual([claim, op, side, []]);
                }
            }
        }
    }, 60_000);

    it("leaves the administrators' policies in place, and nothing to reconcile", async () => {
        for (const kind of KINDS) {
            expect([kind, (await ids(kind, {}, ["admin"])).length]).toEqual([kind, CASES[kind].stored.length + 1]);
        }
        const again = await ensureTablePolicies(stand.connection, stand.compiled);
        expect(again.unchanged).toBe(KINDS.length + Object.keys(LITERALS).length);
        const client = { query: async <R>(text: string, values?: unknown[]) => ({ rows: (await stand.db.query<R>(text, values)).rows }) };
        expect(formatPolicyDrift(await checkPolicyDrift(client, stand.compiled))).toBe("");
    }, 60_000);

    it("is never decided in JavaScript, so no evaluator disagrees with the database", () => {
        for (const kind of KINDS) {
            for (const op of OPERATORS) {
                for (const side of SIDES) {
                    expect(evaluatePolicy(comparison(kind, op, side), { uid: "u1", roles: [], row: { [kind]: "a" } })).toBe("unknown");
                }
            }
        }
        expect(evaluatePolicy(compare(authClaim("c"), "eq", literal(true)), { uid: "u1", roles: [], row: null })).toBe("unknown");
    });
});

describe("the SQL a claim compiled to before", () => {
    it("is byte for byte what it was where it worked, so no policy in a database is replaced", () => {
        const claim = "NULLIF(cora.jwt() ->> 'c', '')";
        const column = (claimCast: "text" | "uuid" | "bigint" | "numeric") => compilePolicyExpression(
            compare(field("x"), "eq", authClaim("c")),
            { slug: "t", table: "t", columns: { x: { column: "x", claimCast } }, links: {}, idKey: "id", rules: [], auth: false }
        );
        expect(column("text")).toBe(`x = (SELECT ${claim})`);
        expect(column("bigint")).toBe(`x = (SELECT CASE WHEN ${claim} ~ '^-?[0-9]{1,18}$' THEN (${claim})::bigint END)`);
        expect(column("numeric")).toBe(`x = (SELECT CASE WHEN ${claim} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${claim})::numeric END)`);
        expect(column("uuid")).toContain(`THEN (${claim})::uuid END)`);
        expect(compilePolicyExpression(compare(authClaim("c"), "eq", literal("acme")))).toBe(`(SELECT ${claim} = 'acme')`);
        expect(compilePolicyExpression(compare(authClaim("c"), "eq", literal(null)))).toBe(`(SELECT ${claim} IS NULL)`);
    });
});
