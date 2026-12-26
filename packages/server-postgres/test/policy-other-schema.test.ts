/**
 * A rule that looks something up in another table, from a table in another
 * schema.
 *
 * The compiled `EXISTS` named the looked-up table without its schema when it
 * lives in `public`, so it was looked for in the schema of the table the rule
 * is on: the policy could not be created there, or — with a table of the same
 * name in that schema — it read that one and let its rows decide who sees what.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, policy, type AnyTableDef } from "@corabase/types";
import { compilePolicyExpression, compileSchema, policyTableResolver } from "@corabase/common";

import { grantTables, policyStand, runAs } from "./helpers/policy-stand";

/** Memberships in `public`: u1 is in org A. */
const members = defineTable("members", {
    columns: { id: col.integer().primaryKey(), orgId: col.text("org_id"), userId: col.text("user_id") },
    rls: "admin-only"
});
/** The same SQL name in `crm`. */
const crmMembers = defineTable("crm_members", {
    schema: "crm",
    table: "members",
    columns: { id: col.integer().primaryKey(), orgId: col.text("org_id"), userId: col.text("user_id") },
    rls: "admin-only"
});
const isMember = policy.existsIn({
    table: "members",
    where: policy.and(
        policy.compare(policy.field("orgId"), "eq", policy.outerField("orgId")),
        policy.compare(policy.field("userId"), "eq", policy.authUid())
    )
});
const deals = defineTable("deals", {
    schema: "crm",
    columns: { id: col.integer().primaryKey(), orgId: col.text("org_id") },
    rls: [{ operation: "select", condition: isMember }]
});
const invoices = defineTable("invoices", {
    schema: "crm",
    columns: { id: col.integer().primaryKey(), orgId: col.text("org_id").notNull() },
    tenant: { field: "orgId", from: { membership: { table: "members", userField: "userId", tenantField: "orgId" } } },
    rls: [{ operation: "select", access: "public" }]
});

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

async function stand(defs: AnyTableDef[], prepare?: (on: PGlite) => Promise<unknown>): Promise<PGlite> {
    const booted = await policyStand(defs, prepare);
    db = booted.db;
    expect(booted.result.failures).toEqual([]);
    return db;
}
const ids = async (on: PGlite, uid: string, table: string): Promise<unknown[]> =>
    (await runAs(on, { uid, roles: ["user"] }, `SELECT id FROM ${table} ORDER BY id`)).map(row => row.id);

describe("a rule on a table in another schema", () => {
    it.each(["deals", "invoices"])("reads the public table it names: crm.%s", async table => {
        const on = await stand([members, deals, invoices]);
        // The lookup runs as the caller, who sees their own memberships.
        await on.exec(`
            CREATE POLICY own ON public.members FOR SELECT USING (user_id = cora.uid());
            INSERT INTO public.members VALUES (1, 'A', 'u1');
            INSERT INTO crm.${table} VALUES (1, 'A'), (2, 'B');
        `);
        expect(await ids(on, "u1", `crm.${table}`)).toEqual([1]);
        expect(await ids(on, "u2", `crm.${table}`)).toEqual([]);
    }, 60_000);

    it.each(["deals", "invoices"])("is not decided by a table of the same name in its own schema: crm.%s", async table => {
        const on = await stand([members, deals, invoices], async database => {
            await database.exec("CREATE TABLE crm.members (id integer PRIMARY KEY, org_id text, user_id text)");
            await grantTables(database);
        });
        await on.exec(`
            CREATE POLICY own ON public.members FOR SELECT USING (user_id = cora.uid());
            INSERT INTO public.members VALUES (1, 'A', 'u1');
            INSERT INTO crm.members VALUES (1, 'A', 'u2');
            INSERT INTO crm.${table} VALUES (1, 'A');
        `);
        expect(await ids(on, "u1", `crm.${table}`)).toEqual([1]);
        expect(await ids(on, "u2", `crm.${table}`)).toEqual([]);
    }, 60_000);
});

describe("a name two tables carry in different schemas", () => {
    const hrMembers = defineTable("hr_members", { schema: "hr", table: "members", columns: { id: col.integer().primaryKey() }, rls: "admin-only" });

    it("is the table whose slug it is", () => {
        const resolve = policyTableResolver(compileSchema([crmMembers, members, deals]).map(table => table.descriptor));
        expect(compilePolicyExpression(isMember, resolve("deals"), { resolveTable: resolve })).toContain('FROM "public"."members"');
    });

    it("is refused where it is no table's slug, instead of taking the first", () => {
        const resolve = policyTableResolver(compileSchema([crmMembers, hrMembers]).map(table => table.descriptor));
        expect(() => resolve("members")).toThrow(/"crm"\."members".*"hr"\."members".*slug/);
        expect(resolve("crm_members")?.schema).toBe("crm");
        expect(resolve("nothing")).toBeUndefined();
    });
});
