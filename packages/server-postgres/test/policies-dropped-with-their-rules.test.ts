import { PGlite } from "@electric-sql/pglite";
import type { SecurityRule } from "@corabase/types";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { describeRulesDropped, ensureTablePolicies } from "../src/schema/ensure-policies";
import type { Queryable } from "../src/schema/ensure-tables";
import { isDerivedJunctionPolicyName } from "../src/security/policy-drift";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { compileSet } from "./helpers/plan-tables";

/**
 * Provisioning that drops a collection's every generated rule says so.
 *
 * A backend built from the scaffold's `collections` array, before that array
 * carried the index's `defaultSecurityRules`, saw `posts` with no rules and
 * provisioned it locked: the boot dropped the twelve generated policies the
 * defaults had made, for every server sharing the database, and logged
 * "Applied 12 RLS policy statement(s)". Dropping a superseded generated policy
 * is right — an edited rule must not leave its old grant behind — but a
 * collection that declares no rule at all while the database still holds the
 * ones it had is what a lost `defaultSecurityRules` looks like. The result
 * names each policy so the boot can warn.
 */

const posts = (securityRules?: SecurityRule[]): LegacyCollectionConfig => ({
    name: "Posts", slug: "posts", table: "posts", schema: "public",
    properties: { id: { name: "ID", type: "string", isId: true }, author_id: { name: "A", type: "string" } },
    ...(securityRules ? { securityRules } : {})
});

const DEFAULTS: SecurityRule[] = [
    { operation: "select", access: "public" },
    { operations: ["insert", "update", "delete"], roles: ["admin"] }
];

async function database(): Promise<{ db: PGlite; queryable: Queryable }> {
    const db = new PGlite();
    await db.exec('CREATE TABLE "public"."posts" ("id" TEXT PRIMARY KEY, "author_id" TEXT);');
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    const queryable: Queryable = {
        async query<T>(text: string): Promise<{ rows: T[] }> {
            const results = await db.exec(text);
            return { rows: (results[results.length - 1]?.rows ?? []) as T[] };
        }
    };
    return { db, queryable };
}

async function policyNames(db: PGlite): Promise<string[]> {
    const { rows } = await db.query<{ policyname: string }>(
        "SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'posts' ORDER BY policyname");
    return rows.map(r => r.policyname);
}

describe("provisioning a collection that lost its rules", () => {
    it("names every generated policy it drops for a collection that now declares none", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTablePolicies(queryable, compileSet([posts(DEFAULTS)]));
            const generated = (await policyNames(db)).filter(name => /^posts_(select|insert|update|delete|all)_[0-9a-f]{7}/.test(name));
            expect(generated.length).toBeGreaterThan(0);

            const result = await ensureTablePolicies(queryable, compileSet([posts()]));

            expect(result.rulesDropped).toEqual([{ table: "public.posts", policies: generated }]);
            // Dropped all the same: the declared state wins, and the boot warns.
            expect(await policyNames(db)).toEqual(expect.not.arrayContaining(generated));
        } finally {
            await db.close();
        }
    }, 30_000);

    it("says nothing when a rule was edited, which supersedes its old policy by design", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTablePolicies(queryable, compileSet([posts(DEFAULTS)]));
            const result = await ensureTablePolicies(queryable, compileSet([posts([{ operation: "all", ownerField: "author_id" }])]));

            expect(result.orphansDropped).toBeGreaterThan(0);
            expect(result.rulesDropped).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);

    // Declaring a junction as its own table replaces the rules derived from its
    // two ends. Left behind, those permissive grants kept admitting what the
    // declared rules refuse.
    it("drops the rules derived for a junction once the table declares its own", async () => {
        const { db, queryable } = await database();
        try {
            await db.exec(`
                CREATE POLICY "posts_default_edge_read" ON "public"."posts" FOR SELECT USING (true);
                CREATE POLICY "posts_default_edge_write_insert" ON "public"."posts" FOR INSERT WITH CHECK (true);
                CREATE POLICY "posts_default_edge_mine" ON "public"."posts" FOR SELECT USING (true);
            `);
            await ensureTablePolicies(queryable, compileSet([posts([{ operation: "all", ownerField: "author_id" }])]));
            const names = await policyNames(db);
            expect(names).not.toContain("posts_default_edge_read");
            expect(names).not.toContain("posts_default_edge_write_insert");
            // Not a name Corabase writes, so it is somebody's own.
            expect(names).toContain("posts_default_edge_mine");
        } finally {
            await db.close();
        }
    }, 30_000);

    // Postgres keeps 63 bytes of a policy's name. A long junction name leaves
    // room for only part of "_default_edge_write_insert".
    it.each([40, 45, 55])("knows a derived rule by the name Postgres cut it to, on a table of %d characters", length => {
        const table = "j".repeat(length);
        for (const suffix of ["read", "write_insert", "write_update", "write_delete"]) {
            const stored = `${table}_default_edge_${suffix}`.slice(0, 63);
            expect(isDerivedJunctionPolicyName(stored, table)).toBe(true);
            expect(isDerivedJunctionPolicyName(`${stored.slice(0, 60)}zzz`, table)).toBe(false);
        }
        expect(isDerivedJunctionPolicyName(table, table)).toBe(false);
        expect(isDerivedJunctionPolicyName(`${table}_mine`, table)).toBe(false);
    });

    // `<table>_select_<hash>` passes 63 bytes on a table name over 48, so the
    // stored name ends inside the hash, or before it.
    it.each([47, 49, 52, 55, 58, 61])("replaces the grant of an edited rule on a table of %d characters", async length => {
        const { db, queryable } = await database();
        const table = "p".repeat(length);
        const collection = (rule: SecurityRule): LegacyCollectionConfig => ({ ...posts([rule]), slug: table, table });
        const grants = async () => (await db.query<{ policyname: string; qual: string }>(
            `SELECT policyname, qual FROM pg_policies WHERE tablename = '${table}' AND qual = 'true' AND 'public' = ANY(roles)`)).rows;
        try {
            await db.exec(`CREATE TABLE "public"."${table}" ("id" TEXT PRIMARY KEY, "author_id" TEXT);
                CREATE POLICY "${table.slice(0, 40)}_by_hand" ON "public"."${table}" FOR SELECT TO postgres USING (true);`);
            await ensureTablePolicies(queryable, compileSet([collection({ operation: "select", access: "public" })]));
            expect(await grants()).toHaveLength(1);
            await ensureTablePolicies(queryable, compileSet([collection({ operation: "all", ownerField: "author_id" })]));
            expect(await grants()).toEqual([]);
            const { rows } = await db.query(`SELECT 1 FROM pg_policies WHERE policyname LIKE '%_by_hand'`);
            expect(rows).toHaveLength(1);
        } finally {
            await db.close();
        }
    }, 60_000);

    it("says nothing on a boot that changes nothing", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTablePolicies(queryable, compileSet([posts()]));
            expect((await ensureTablePolicies(queryable, compileSet([posts()]))).rulesDropped).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);
});

describe("the warning", () => {
    it("names each policy, what it means for the table, and the likely cause", () => {
        const line = describeRulesDropped({ table: "public.posts", policies: ["posts_insert_3561e70_0", "posts_select_841c287"] });
        expect(line).toContain('"public.posts" is `rls: "admin-only"` now');
        expect(line).toContain("posts_insert_3561e70_0, posts_select_841c287");
        expect(line).toContain("Only administrators reach its rows now");
        expect(line).toContain("defaultRls");
        expect(line).toContain("backend/schema/index.ts");
        expect(line).not.toMatch(/securityRules|collectionsDir|config\/collections/);
    });
});
