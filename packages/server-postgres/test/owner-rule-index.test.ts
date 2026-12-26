/**
 * An owner rule on a uuid or integer column reads the caller's rows off the
 * column's index, and admits exactly the rows it did when it compared text.
 *
 * `ownerField: "ownerId"` compiled to `(owner_id)::text = (SELECT cora.uid())`.
 * The cast takes every index off the column, so a caller with 5 rows of 5,000
 * read all 5,000 for a page and again for its count. The cast is on the
 * caller's id now, behind a guard. Both spellings are run here, over ids
 * nobody should be matched by, inside every connective a rule can put them in.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compilePolicyExpression, type ClaimCastType, type PolicyTable } from "@corabase/common";
import { policy, type PolicyExpression } from "@corabase/types";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";

const ROWS = 5000;
const OWNERS = 1000;
const uuidOf = (n: number) => `${n.toString(16).padStart(8, "0")}-aaaa-4000-8000-00000000000f`;

/** Each owner column: its SQL type, what the compiler knows of it, and the owner of row `g` in SQL. */
const COLUMNS: { column: string; type: string; claimCast: ClaimCastType; value: string }[] = [
    { column: "by_uuid", type: "uuid", claimCast: "uuid", value: `(lpad(to_hex(g % ${OWNERS}), 8, '0') || '-aaaa-4000-8000-00000000000f')::uuid` },
    { column: "by_small", type: "smallint", claimCast: "bigint", value: `g % ${OWNERS}` },
    { column: "by_int", type: "integer", claimCast: "bigint", value: `g % ${OWNERS} - 3` },
    { column: "by_big", type: "bigint", claimCast: "bigint", value: `9223372036854775807 - g % ${OWNERS}` }
];
const things: PolicyTable = {
    slug: "things", table: "things", idKey: "id", auth: false, rules: [], links: {},
    columns: Object.fromEntries(COLUMNS.map(({ column, claimCast }) => [column, { column, claimCast }]))
};

let db: PGlite;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec(`
        CREATE TABLE things (id int PRIMARY KEY, ${COLUMNS.map(c => `${c.column} ${c.type}`).join(", ")});
        INSERT INTO things SELECT g, ${COLUMNS.map(c => c.value).join(", ")} FROM generate_series(1, ${ROWS}) g;
        INSERT INTO things (id) VALUES (${ROWS + 1});
        ${COLUMNS.map(c => `CREATE INDEX ON things (${c.column});`).join("\n")}
        CREATE TABLE few AS SELECT * FROM things WHERE id <= 12 OR id > ${ROWS - 3};
        ANALYZE;
    `);
}, 120_000);

afterAll(async () => { await db.close(); });

const as = async <T>(uid: string, run: () => Promise<T>): Promise<T> => {
    await db.query("SELECT set_config('app.uid', $1, false)", [uid]);
    return run();
};

interface Node { "Node Type": string; "Actual Rows": number; "Rows Removed by Filter"?: number; Plans?: Node[] }
const readBy = (node: Node): number => (/Scan/.test(node["Node Type"]) ? node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0) : 0)
    + (node.Plans ?? []).reduce((sum, child) => sum + readBy(child), 0);

describe("an owner rule on a column that is not text", () => {
    it.each(COLUMNS)("reads the caller's rows of $type, not the table", async ({ column }) => {
        const owner = String((await db.query<Record<string, unknown>>(`SELECT ${column}::text AS owner FROM things WHERE id = 7`)).rows[0].owner);
        const using = compilePolicyExpression(policy.compare(policy.field(column), "eq", policy.authUid()), things);
        const { rows } = await as(owner, () => db.query<{ "QUERY PLAN": [{ Plan: Node }] }>(
            `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) SELECT * FROM things WHERE ${using}`));
        const plan = rows[0]["QUERY PLAN"][0].Plan;

        expect(plan["Actual Rows"]).toBe(ROWS / OWNERS);
        expect(readBy(plan)).toBeLessThan(20);
    });

    it("admits what the comparison as text admits, for every id and in every place a rule can put it", async () => {
        const uids = [
            uuidOf(1), uuidOf(7).toUpperCase(), uuidOf(3).replace(/-/g, ""), `{${uuidOf(3)}}`, ` ${uuidOf(3)}`, `${uuidOf(3)}\n`, uuidOf(3).slice(1), uuidOf(2_000_000),
            "0", "1", "7", "-2", "-1", "-0", "+1", "01", "1.0", " 1", "1 ", "1\n", "1e0", "0x1", "1_0", "32767", "32768", "2147483648",
            "9223372036854775806", "9223372036854775807", "9223372036854775808", "-9223372036854775808", "-9223372036854775809",
            "99999999999999999999", "9".repeat(300), "anonymous", "service", "alice", "", "NaN", "null", "١", "'; --"
        ];
        const eq = (column: string, flip = false): PolicyExpression => flip
            ? policy.compare(policy.authUid(), "eq", policy.field(column)) : policy.compare(policy.field(column), "eq", policy.authUid());
        // `X` is where the comparison stands, in the rule and in the spelling it had.
        const places: [string, (own: PolicyExpression, column: string) => PolicyExpression][] = [
            ["X", own => own],
            ["NOT (X)", own => policy.not(own)],
            ["(X) OR (id = 3)", own => policy.or(own, policy.compare(policy.field("id"), "eq", policy.literal(3)))],
            ["NOT ((id > 3) AND (X))", own => policy.not(policy.and(policy.compare(policy.field("id"), "gt", policy.literal(3)), own))],
            ["NOT (NOT (X))", own => policy.not(policy.not(own))]
        ];
        let admitted = 0;
        for (const uid of uids) {
            const parts: string[] = [];
            for (const { column } of COLUMNS) {
                const asText = `(${column})::text = (SELECT cora.uid())`;
                for (const [index, [shape, rule]] of places.entries()) {
                    const compiled = compilePolicyExpression(rule(eq(column, index % 2 === 1), column), things);
                    const where = (sql: string) => `(SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM few WHERE ${sql})`;
                    parts.push(`SELECT '${column} ${shape}' AS place, ${where(shape.replace("X", asText))} AS before, ${where(compiled)} AS after`);
                }
                // The other table of an `existsIn`, negated and not: its WHERE takes NULL and false alike.
                for (const not of [false, true]) {
                    const exists = policy.existsIn({ table: "things", where: policy.and(
                        eq(column), policy.compare(policy.field("id"), "eq", policy.outerField("id"))) });
                    const compiled = compilePolicyExpression(not ? policy.not(exists) : exists, { ...things, table: "few" }, { resolveTable: () => things });
                    const before = `${not ? "NOT " : ""}EXISTS (SELECT 1 FROM things t WHERE (t.${column})::text = (SELECT cora.uid()) AND t.id = few.id)`;
                    const where = (sql: string) => `(SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM few WHERE ${sql})`;
                    parts.push(`SELECT '${column} exists ${not}' AS place, ${where(before)} AS before, ${where(compiled)} AS after`);
                }
            }
            const { rows } = await as(uid, () => db.query<{ place: string; before: string; after: string }>(parts.join(" UNION ALL ")));
            for (const row of rows) {
                expect({ uid, place: row.place, rows: row.after }).toEqual({ uid, place: row.place, rows: row.before });
                if (row.place.endsWith(" X") && row.before) admitted++;
            }
        }
        // The ids that own rows are among them, or the two would agree on nothing.
        expect(admitted).toBeGreaterThanOrEqual(6);
    }, 120_000);
});
