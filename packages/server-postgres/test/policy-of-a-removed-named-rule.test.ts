/**
 * A rule with a `name` was removed, or its name changed: its policy goes with it.
 *
 * Postgres ORs permissive policies, so the policy a named rule had made went on
 * granting after the rule was gone, on every server and after every push. A
 * name alone cannot tell it from a policy a person wrote; the stamp Corabase
 * leaves on what it writes can.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { applyPoliciesFile, stampableTables } from "../src/cli-push";
import { describeNamedDropped, ensureTablePolicies, policyStampSql } from "../src/schema/ensure-policies";
import { generatePostgresPoliciesDdl, planTablePolicies } from "../src/schema/generate-postgres-ddl-logic";
import { formatPolicyPushPlan, planPolicyPush } from "../src/schema/push-policy-plan";
import { checkPolicyDrift, dropOrphanedPolicies, formatPolicyDrift, type Queryable } from "../src/security/policy-drift";
import { policyStand, runAs } from "./helpers/policy-stand";

const table = (slug: string, rls: SecurityRule[] | "admin-only" | "unmanaged"): AnyTableDef => defineTable(slug, {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
    rls
});
const EVERYONE: SecurityRule = { name: "everyone_reads", operation: "select", access: "public" };
const OWN: SecurityRule = { name: "own_rows", operation: "select", ownerField: "ownerId" };
const GATE: SecurityRule = { name: "low_ids", operation: "select", mode: "restrictive", using: "{id} < 2" };
const LOCK = { attempts: 1, lockTimeoutMs: 500, backoffMs: () => 1 };

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

async function served(rules: SecurityRule[]): Promise<PGlite> {
    const stand = await policyStand([table("docs", rules)]);
    db = stand.db;
    await db.exec("INSERT INTO docs VALUES (1, 'u1'), (2, 'u2')");
    return db;
}
/** The database as the CLI and the boot both reach it: parameters where given, several statements where not. */
const client = (on: PGlite): Queryable => ({
    async query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
        if (values) return on.query<R>(text, values);
        const results = await on.exec(text);
        return { rows: (results[results.length - 1]?.rows ?? []) as R[] };
    }
});
const boot = (on: PGlite, defs: AnyTableDef[]) => ensureTablePolicies(client(on), compileSchema(defs), undefined, LOCK);
/** What `cora db push` does to policies once Atlas is done. */
async function push(on: PGlite, defs: AnyTableDef[]) {
    const compiled = compileSchema(defs);
    const ddl = generatePostgresPoliciesDdl(compiled);
    await applyPoliciesFile(client(on), ddl, {
        statements: stampableTables(planTablePolicies(compiled), ddl).map(plan => policyStampSql(plan)).filter((sql): sql is string => sql !== undefined)
    });
    return dropOrphanedPolicies(client(on), await checkPolicyDrift(client(on), compiled, { adminRoleAvailable: true }), compiled);
}
const reads = async (on: PGlite, uid: string): Promise<unknown[]> =>
    (await runAs(on, { uid, roles: ["user"] }, "SELECT id FROM docs ORDER BY id")).map(row => row.id);
const names = async (on: PGlite, of = "docs"): Promise<string[]> =>
    (await on.query<{ name: string }>("SELECT policyname AS name FROM pg_policies WHERE tablename = $1", [of])).rows.map(row => row.name);

describe.each([
    ["a boot", async (on: PGlite, defs: AnyTableDef[]) => { await boot(on, defs); }],
    ["`cora db push`", async (on: PGlite, defs: AnyTableDef[]) => { await push(on, defs); }]
])("%s, once a named rule is gone from the schema", (_what, apply) => {
    it("takes its grant away, when another rule replaced it", async () => {
        const on = await served([EVERYONE]);
        expect(await reads(on, "u1")).toEqual([1, 2]);
        await apply(on, [table("docs", [OWN])]);
        expect(await reads(on, "u1")).toEqual([1]);
    }, 60_000);

    it("takes its grant away, when the table is admin-only now", async () => {
        const on = await served([EVERYONE]);
        await apply(on, [table("docs", "admin-only")]);
        expect(await reads(on, "u1")).toEqual([]);
    }, 60_000);

    it("takes its gate away", async () => {
        const on = await served([EVERYONE, GATE]);
        expect(await reads(on, "u1")).toEqual([1]);
        await apply(on, [table("docs", [EVERYONE])]);
        expect(await reads(on, "u1")).toEqual([1, 2]);
    }, 60_000);

    it("leaves every policy that carries no stamp, whatever its comment", async () => {
        const on = await served([EVERYONE]);
        await on.exec(`
            CREATE POLICY by_hand ON docs FOR SELECT USING (id = 1);
            CREATE POLICY noted ON docs FOR SELECT USING (id = 1);
            COMMENT ON POLICY noted ON docs IS 'rebase: ask Ana before touching this';
            COMMENT ON POLICY everyone_reads ON docs IS NULL;
        `);
        await apply(on, [table("docs", [OWN])]);
        expect(await names(on)).toEqual(expect.arrayContaining(["by_hand", "noted", "everyone_reads"]));
    }, 60_000);

    it("leaves the policies of a table this schema does not declare, or does not manage", async () => {
        const stand = await policyStand([table("docs", [EVERYONE]), table("notes", [{ ...EVERYONE, name: "notes_read" }])]);
        db = stand.db;
        await apply(db, [table("docs", [OWN])]);
        expect(await names(db, "notes")).toContain("notes_read");
        await apply(db, [table("docs", [OWN]), table("notes", "unmanaged")]);
        expect(await names(db, "notes")).toContain("notes_read");
    }, 60_000);
});

describe("what is said of it", () => {
    it("names it in the boot's log, and says a gate let go of rows", async () => {
        const on = await served([EVERYONE, GATE]);
        const { namedDropped, rulesDropped } = await boot(on, [table("docs", [OWN])]);
        expect(rulesDropped).toEqual([]);
        expect(namedDropped).toEqual([{ table: "public.docs", policies: [{ name: "everyone_reads", restrictive: false }, { name: "low_ids", restrictive: true }] }]);
        expect(describeNamedDropped(namedDropped[0])).toMatch(/"everyone_reads", "low_ids" from "public\.docs".*"low_ids" was restrictive/s);
        expect((await boot(on, [table("docs", [OWN])])).unchanged).toBe(1);
    }, 60_000);

    it("lists it as one the push drops, in the dry run and in the drift report", async () => {
        const on = await served([EVERYONE]);
        await on.exec("CREATE POLICY by_hand ON docs FOR SELECT USING (id = 1)");
        const compiled = compileSchema([table("docs", [OWN])]);
        const plan = await planPolicyPush(client(on), compiled, { adminRoleAvailable: true, prunePolicies: true });
        expect(plan.drop.map(policy => policy.name)).toEqual(["everyone_reads"]);
        expect(plan.prune.map(policy => policy.name)).toEqual(["by_hand"]);
        expect(formatPolicyPushPlan(plan).changes.join("\n")).toMatch(/"everyone_reads".*left by a rule edited or removed since/);
        const said = formatPolicyDrift(await checkPolicyDrift(client(on), compiled, { adminRoleAvailable: true }));
        expect(said).toMatch(/"everyone_reads": left behind when its rule was changed or removed/);
        expect(said).toMatch(/"by_hand": written by hand or by another tool/);
    }, 60_000);
});
