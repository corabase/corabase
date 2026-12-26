/**
 * What a caller can read at every step a policy change commits.
 *
 * A server goes on answering while its rules are replaced, so the state after
 * each committed statement is one somebody reads in. At none of them may a
 * caller have a row neither the old rules nor the new ones give them.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { applyDeclaredPolicies } from "../src/cli-push";
import { generatePostgresPoliciesDdl } from "../src/schema/generate-postgres-ddl-logic";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { checkPolicyDrift, dropOrphanedPolicies, type Queryable } from "../src/security/policy-drift";
import { policyStand, runAs } from "./helpers/policy-stand";

type Rules = readonly [SecurityRule, ...SecurityRule[]];
const docs = (rules: Rules): AnyTableDef[] => [defineTable("docs", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id"), orgId: col.text("org_id") },
    rls: rules
})];
const EVERYONE: SecurityRule = { operation: "select", access: "public" };
const ORG_A: SecurityRule = { operation: "select", mode: "restrictive", using: "{org_id} = 'A'" };

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

/** Rows 1 and 2 are u1's, in A and B; row 3 is u2's, in A. */
async function served(rules: Rules): Promise<PGlite> {
    const stand = await policyStand(docs(rules));
    db = stand.db;
    await db.exec("INSERT INTO docs VALUES (1, 'u1', 'A'), (2, 'u1', 'B'), (3, 'u2', 'A')");
    return db;
}

/** A connection that notes, after each thing it runs, the rows u1 reads then. */
function watched(on: PGlite): { connection: Queryable; seen: unknown[][] } {
    const seen: unknown[][] = [];
    return {
        seen,
        connection: {
            async query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
                try {
                    if (values) return await on.query<R>(text, values);
                    const results = await on.exec(text);
                    return { rows: (results[results.length - 1]?.rows ?? []) as R[] };
                } finally {
                    if (!/^\s*SELECT/.test(text)) {
                        seen.push((await runAs(on, { uid: "u1", roles: ["user"] }, "SELECT id FROM docs ORDER BY id")).map(row => row.id));
                    }
                }
            }
        }
    };
}

describe("`cora db push`, dropping what the rules before it left", () => {
    // Two permissive policies admit an update neither admits alone: the old one
    // lets the row be changed, the new one lets the changed row stay.
    it("never has the old rules and the new ones in force together", async () => {
        const on = await served([EVERYONE, { operation: "update", using: "{org_id} = 'A'" }]);
        const now = compileSchema(docs([EVERYONE, { operation: "update", using: "{owner_id} = 'u1' AND {org_id} = 'B'" }]));
        // Row 3 is u2's in A: the old rule keeps it in A, the new one gives it to nobody.
        const steal = async () => (await runAs(on, { uid: "u1", roles: ["user"] }, "UPDATE docs SET owner_id = 'u1', org_id = 'B' WHERE id = 3 RETURNING id").catch(() => [])).length;
        expect(await steal()).toBe(0);
        const stolen: number[] = [];
        const { connection } = watched(on);
        const stepping: Queryable = {
            async query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
                const result = await connection.query<R>(text, values);
                if (text === "COMMIT") stolen.push(await steal());
                return result;
            }
        };
        const { superseded } = await applyDeclaredPolicies(stepping, now, generatePostgresPoliciesDdl(now), { statements: [] }, { adminRoleAvailable: true });
        expect(superseded).toHaveLength(1);
        expect(stolen).toEqual([0]);
        expect((await checkPolicyDrift(connection, now, { adminRoleAvailable: true })).orphaned).toEqual([]);
    }, 60_000);

    it("drops a grant and the gate that narrowed it at once", async () => {
        const on = await served([EVERYONE, ORG_A]);
        const now = compileSchema(docs([{ operation: "insert", ownerField: "ownerId" }]));
        const { connection, seen } = watched(on);
        const { dropped } = await dropOrphanedPolicies(connection, await checkPolicyDrift(connection, now, { adminRoleAvailable: true }), now);
        expect(dropped).toHaveLength(2);
        expect(seen).toEqual([[]]);
    }, 60_000);
});

describe("a start, when a table's policies cannot all be applied in one transaction", () => {
    const LOCK = { attempts: 1, lockTimeoutMs: 500, backoffMs: () => 1 };
    /** A rule whose policy Postgres refuses, so the table's one transaction rolls back. */
    const REFUSED: SecurityRule = { operation: "delete", using: "not_there_yet({owner_id})" };
    const gate = (using: string, name = "gate"): SecurityRule => ({ name, operation: "select", mode: "restrictive", using });
    const within = (seen: unknown[][], old: unknown[], now: unknown[]) =>
        seen.filter(rows => !rows.every(id => old.includes(id)) && !rows.every(id => now.includes(id)));

    it.each([
        ["a gate that says something else", [EVERYONE, gate("{org_id} = 'A'")], [EVERYONE, gate("{owner_id} = 'u1'")], [1, 3], [1, 2]],
        ["two gates that change together",
            [EVERYONE, gate("{org_id} = 'A'"), gate("true", "other")], [EVERYONE, gate("true"), gate("{owner_id} = 'u1'", "other")], [1, 3], [1, 2]],
        ["a gate that lets go as a grant tightens", [EVERYONE, gate("{org_id} = 'A'")], [{ operation: "select", ownerField: "ownerId" }, gate("true")], [1, 3], [1, 2]]
    ] satisfies [string, Rules, Rules, number[], number[]][])("shows nobody a row neither the old nor the new rules give: %s", async (_what, before, after, old, now) => {
        const on = await served(before);
        const { connection, seen } = watched(on);
        const result = await ensureTablePolicies(connection, compileSchema(docs([...after, REFUSED])), undefined, LOCK);
        expect(result.failures).toHaveLength(1);
        expect(within(seen, old, now)).toEqual([]);
        expect(seen[seen.length - 1]).toEqual(now);
    }, 60_000);

    it("puts nothing new beside a grant of the old rules it cannot drop", async () => {
        const named = (using: string): SecurityRule => ({ name: "readers", operation: "select", using });
        const on = await served([named("{org_id} = 'A'"), gate("{owner_id} = 'u1'")]);
        const { connection, seen } = watched(on);
        const held: Queryable = {
            query: async (text, values) => {
                if (/DROP POLICY IF EXISTS "readers"/.test(text)) throw Object.assign(new Error("must be owner of table docs"), { code: "42501" });
                return connection.query(text, values);
            }
        };
        const result = await ensureTablePolicies(held, compileSchema(docs([named("{owner_id} = 'u1'"), gate("true")])), undefined, LOCK);
        expect(result.failures[0].kept).toEqual(["readers", "gate"]);
        expect(within(seen, [1], [1, 2])).toEqual([]);
        expect((await runAs(on, { uid: "u1", roles: ["user"] }, "SELECT id FROM docs")).map(row => row.id)).toEqual([1]);
    }, 60_000);
});
