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

import { checkPolicyDrift, dropOrphanedPolicies, type Queryable } from "../src/security/policy-drift";
import { policyStand, runAs } from "./helpers/policy-stand";

const docs = (rules: SecurityRule[]): AnyTableDef[] => [defineTable("docs", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id"), orgId: col.text("org_id") },
    rls: rules
})];
const EVERYONE: SecurityRule = { operation: "select", access: "public" };
const ORG_A: SecurityRule = { operation: "select", mode: "restrictive", using: "{org_id} = 'A'" };

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

/** Rows 1 and 2 are u1's, in A and B; row 3 is u2's, in A. */
async function served(rules: SecurityRule[]): Promise<PGlite> {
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
    it("drops a grant and the gate that narrowed it at once", async () => {
        const on = await served([EVERYONE, ORG_A]);
        const now = compileSchema(docs([{ operation: "insert", ownerField: "ownerId" }]));
        const { connection, seen } = watched(on);
        const { dropped } = await dropOrphanedPolicies(connection, await checkPolicyDrift(connection, now, { adminRoleAvailable: true }), now);
        expect(dropped).toHaveLength(2);
        expect(seen).toEqual([[]]);
    }, 60_000);
});
