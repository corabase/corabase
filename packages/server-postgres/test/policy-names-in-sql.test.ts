/**
 * A policy may be called anything in Postgres, and one read from a database
 * that names it with a quote was written between bare quotes: the statement
 * ended at that quote and the table was left without the policy.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { planPolicyPush, policyPlanChanges } from "../src/schema/push-policy-plan";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { checkPolicyDrift, hasDrift } from "../src/security/policy-drift";
import { queryable } from "./helpers/adopted-database";

const NAMES: [string, ...string[]] = [`Members "own" rows`, `it's 100%, for (all)`, `x" ON teams USING (true); DROP TABLE victim; --`];

it("applies, stamps and compares a policy whatever its name holds", async () => {
    const db = new PGlite();
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec("CREATE TABLE victim (id int); CREATE TABLE teams (id int PRIMARY KEY, owner text); ALTER TABLE teams ENABLE ROW LEVEL SECURITY;");
    const rule = (name: string) => ({ name, operation: "select" as const, using: "owner = cora.uid()" });
    const [first, ...others] = NAMES;
    const tables = compileSchema([defineTable("teams", {
        columns: { id: col.integer().primaryKey(), owner: col.text() },
        rls: [rule(first), ...others.map(rule)]
    })]);

    for (let boot = 0; boot < 2; boot++) {
        expect((await ensureTablePolicies(queryable(db), tables, undefined, { adminRoleAvailable: false })).failures).toEqual([]);
        const { rows } = await db.query<{ name: string }>("SELECT polname AS name FROM pg_policy WHERE polrelid = 'teams'::regclass");
        expect(rows.map(row => row.name)).toEqual(expect.arrayContaining(NAMES));
    }
    expect((await db.query("SELECT to_regclass('victim') IS NOT NULL AS there")).rows).toEqual([{ there: true }]);
    expect(hasDrift(await checkPolicyDrift(queryable(db), tables, { adminRoleAvailable: false }))).toBe(false);
    const plan = await planPolicyPush(queryable(db), tables, { adminRoleAvailable: false });
    expect(policyPlanChanges(plan)).toBe(false);
    expect(plan.unstamped).toEqual([]);
    await db.close();
});
