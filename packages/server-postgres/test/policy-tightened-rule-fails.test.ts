/**
 * A rule was edited, and the policy for its new text cannot be created.
 *
 * Postgres ORs permissive policies, so the policy the old rule made, left in
 * place, goes on admitting everyone it admitted, while the boot said the table
 * denied. What the table no longer declares goes whether or not its
 * replacement arrives; what it still declares stays, and lands.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { describePolicyFailure, ensureTablePolicies, type PolicyEnsureResult } from "../src/schema/ensure-policies";
import type { Queryable } from "../src/schema/ensure-tables";
import { bootConnection, policyStand, runAs } from "./helpers/policy-stand";

type Rules = readonly [SecurityRule, ...SecurityRule[]];
const docs = (rules: Rules): AnyTableDef[] => [defineTable("docs", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id"), orgId: col.text("org_id") },
    rls: rules
})];
const OPEN: SecurityRule = { operation: "select", access: "public" };
const OWN_INSERT: SecurityRule = { operation: "insert", ownerField: "ownerId" };
/** A rule whose policy Postgres refuses: a migration has not added the function yet. */
const NOT_YET: SecurityRule = { operation: "select", using: "not_there_yet({owner_id})" };
const LOCK = { attempts: 2, lockTimeoutMs: 200, backoffMs: () => 1 };

/** A connection that takes one statement per query, as an extended-protocol driver does. */
const oneAtATime = (db: PGlite): Queryable => ({ query: <T>(text: string) => db.query<T>(text) });
/** `connection`, refusing with `code` every statement `refuses` picks. */
const refusing = (connection: Queryable, refuses: (text: string) => boolean, code: string): Queryable => ({
    query: async <T>(text: string) => {
        if (refuses(text)) throw Object.assign(new Error(`refused for the test (${code})`), { code });
        return connection.query<T>(text);
    }
});
const dropsOldPolicy = (text: string): boolean => /DROP POLICY IF EXISTS "docs_select_841c287"/.test(text);

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

async function openTable(rules: Rules = [OPEN, OWN_INSERT]): Promise<PGlite> {
    const stand = await policyStand(docs(rules));
    db = stand.db;
    expect(stand.result.failures).toEqual([]);
    await db.exec("INSERT INTO docs VALUES (1, 'u1', 'A'), (2, 'u2', 'B')");
    return db;
}
const reads = async (on: PGlite, uid: string, roles = ["user"]): Promise<unknown[]> =>
    (await runAs(on, { uid, roles }, "SELECT id FROM docs ORDER BY id")).map(row => row.id);
const policyNames = async (on: PGlite): Promise<string[]> =>
    (await on.query<{ name: string }>("SELECT policyname AS name FROM pg_policies WHERE tablename = 'docs' ORDER BY 1")).rows.map(row => row.name);
const boot = (connection: Queryable, rules: Rules): Promise<PolicyEnsureResult> =>
    ensureTablePolicies(connection, compileSchema(docs(rules)), undefined, LOCK);

describe.each([
    ["one transaction per table", bootConnection],
    ["one statement at a time", oneAtATime]
])("a tightened rule whose policy cannot be created (%s)", (_path, connect) => {
    it("stops the old rule's policy from granting, and keeps the rest", async () => {
        const on = await openTable();
        expect(await reads(on, "u1")).toEqual([1, 2]);

        const result = await boot(connect(on), [NOT_YET, OWN_INSERT]);

        expect(await reads(on, "u1")).toEqual([]);
        // The administrators' policies and the unchanged rule are in force.
        expect(await reads(on, "root", ["admin"])).toEqual([1, 2]);
        await runAs(on, { uid: "u1", roles: ["user"] }, "INSERT INTO docs VALUES (3, 'u1', 'A')");
        await expect(runAs(on, { uid: "u1", roles: ["user"] }, "INSERT INTO docs VALUES (4, 'u2', 'A')")).rejects.toThrow(/row-level security/);

        expect(result.failures).toHaveLength(1);
        expect(result.failures[0].error).toContain("not_there_yet");
        const said = describePolicyFailure(result.failures[0]);
        expect(said).toMatch(/"public\.docs".*docs_select_\w+.*refused/s);
        expect(said).not.toMatch(/stays as the database had it/);
    }, 60_000);

    it("is put right by the boot after its policy can be created", async () => {
        const on = await openTable();
        await boot(connect(on), [NOT_YET, OWN_INSERT]);
        await on.exec("CREATE FUNCTION not_there_yet(owner text) RETURNS boolean LANGUAGE sql AS $$ SELECT owner = cora.uid() $$");

        const result = await boot(connect(on), [NOT_YET, OWN_INSERT]);
        expect(result.failures).toEqual([]);
        expect(await reads(on, "u1")).toEqual([1]);
        expect((await boot(connect(on), [NOT_YET, OWN_INSERT])).unchanged).toBe(1);
    }, 60_000);

    it("does not drop a gate the table no longer declares while a grant is unsettled", async () => {
        const gate: SecurityRule = { operation: "select", mode: "restrictive", using: "{org_id} = 'A'" };
        const on = await openTable([OPEN, gate]);
        expect(await reads(on, "u1")).toEqual([1]);
        await boot(connect(on), [OPEN, NOT_YET]);
        expect(await reads(on, "u1")).toEqual([1]);
    }, 60_000);
});

describe("a policy the table no longer declares that cannot be dropped", () => {
    it.each([["another session holds the table", "55P03"], ["the connection does not own the table", "42501"]])(
        "closes the table to requests: %s", async (_why, code) => {
            const on = await openTable();
            const connection = refusing(bootConnection(on), text => dropsOldPolicy(text) && !/CREATE POLICY/.test(text), code);
            const result = await boot(connection, [NOT_YET, OWN_INSERT]);

            expect(result.unsecured).toEqual([{ table: "public.docs", error: expect.stringContaining("docs_select_841c287"), grantWithdrawn: true, rlsOn: true }]);
            await expect(reads(on, "u1")).rejects.toThrow(/permission denied/);
        }, 60_000);

    it("does not say the grant was withdrawn when the request role still holds it", async () => {
        const on = await openTable();
        // What a REVOKE by a role that made none of the grants does: a warning, and nothing revoked.
        await on.exec("GRANT SELECT ON docs TO PUBLIC");
        const connection = refusing(bootConnection(on), text => dropsOldPolicy(text) && !/CREATE POLICY/.test(text), "42501");
        const result = await boot(connection, [NOT_YET, OWN_INSERT]);
        expect(result.unsecured.map(table => table.grantWithdrawn)).toEqual([false]);
    }, 60_000);
});

describe("a statement that fails once on a table in use", () => {
    it("leaves the rules that did not change in force", async () => {
        const on = await openTable();
        const unchanged = await policyNames(on);
        // The new rule's CREATE is refused, and so would be every other CREATE.
        const connection = refusing(bootConnection(on), text => /CREATE POLICY/.test(text), "57014");
        const added: SecurityRule = { operation: "delete", ownerField: "ownerId" };
        const result = await boot(connection, [OPEN, OWN_INSERT, added]);

        expect(result.failures).toHaveLength(1);
        expect(await policyNames(on)).toEqual(unchanged);
        expect(await reads(on, "u1")).toEqual([1, 2]);
    }, 60_000);

    it("says a policy it could not replace stays as it was", async () => {
        const on = await openTable();
        await on.exec("ALTER POLICY docs_select_841c287 ON docs USING (org_id = 'A')");
        const connection = refusing(bootConnection(on), text => dropsOldPolicy(text), "55P03");
        // Not a lock timeout of the whole table, which is retried as one: the fallback's own.
        const failing = refusing(connection, text => /CREATE POLICY[\s\S]*CREATE POLICY/.test(text), "57014");
        const result = await boot(failing, [OPEN, OWN_INSERT]);
        expect(await reads(on, "u1")).toEqual([1]);
        expect(describePolicyFailure(result.failures[0])).toMatch(/docs_select_841c287.*stays as the database had it/s);
    }, 60_000);
});

describe("two servers applying the same table at once, one statement at a time", () => {
    it("end with the declared policies and no failure that leaves an old one behind", async () => {
        const on = await openTable();
        await Promise.all([1, 2].map(() => boot(oneAtATime(on), [OWN_INSERT])));
        await boot(oneAtATime(on), [OWN_INSERT]);
        expect(await reads(on, "u1")).toEqual([]);
        expect(await reads(on, "root", ["admin"])).toEqual([1, 2]);
    }, 60_000);
});
