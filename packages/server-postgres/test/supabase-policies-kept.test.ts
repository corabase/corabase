/**
 * Corabase beside a Supabase app, on its database. The app's policies call
 * Supabase's `auth.uid()`. `cora schema introspect` read that as the name
 * `cora.uid()` had before 1.0, and the first push or boot rewrote the
 * policies: supabase-js then got none of its users' rows.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { buildTablesMap, generateSchemaModules } from "../src/schema/introspect-db-logic";
import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { classifyTables } from "../src/schema/introspect-db-structure";
import { planPolicyPush } from "../src/schema/push-policy-plan";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { rewrittenSupabasePolicies, rewrittenSupabasePolicyLines } from "../src/schema/supabase-policies-kept";
import { queryable } from "./helpers/adopted-database";
import { evaluateSchemaModules } from "./helpers/introspect-generation";

const ADA = "00000000-0000-4000-8000-000000000001";
let db: PGlite;

beforeEach(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE ROLE authenticated NOLOGIN; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec(`
        CREATE TABLE teams (id int PRIMARY KEY, created_by uuid NOT NULL); ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
        GRANT ALL ON teams TO authenticated;
        CREATE POLICY "read own" ON teams FOR SELECT USING ((SELECT auth.uid()) = created_by);
        CREATE POLICY "create own" ON teams FOR INSERT TO authenticated WITH CHECK (created_by = auth.uid());
        INSERT INTO teams VALUES (1, '${ADA}');`);
});
afterEach(async () => {
    delete process.env.CORABASE_RLS_IDENTITY;
    await db.close();
});

/** The files `cora schema introspect` writes here, compiled. */
async function introspected() {
    const metadata = await readSchemaMetadata(queryable(db), "public", { forGeneration: true });
    const [table] = generateSchemaModules({
        metadata, supabaseAuth: true,
        classifications: classifyTables(metadata, buildTablesMap(metadata.tables, metadata.columns, metadata.pks, metadata.fks))
    }).tables;
    return { file: table.schemaModule, compiled: compileSchema(evaluateSchemaModules([table.schemaModule])) };
}

/** What supabase-js gets: PostgREST sets the claims and the role, and no setting of Corabase's. */
async function asSupabaseClient(): Promise<unknown[]> {
    await db.exec("BEGIN");
    try {
        await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ADA}', true)`);
        await db.exec(`INSERT INTO teams VALUES (2, '${ADA}')`);
        return (await db.query("SELECT id FROM teams ORDER BY id")).rows;
    } finally {
        await db.exec("ROLLBACK");
    }
}

const stored = async () => (await db.query("SELECT polname, pg_get_expr(polqual, polrelid) AS using, pg_get_expr(polwithcheck, polrelid) AS check FROM pg_policy WHERE polname LIKE '%own' ORDER BY 1")).rows;

it("keeps the Supabase app's access under rls.identity \"supabase\"", async () => {
    process.env.CORABASE_RLS_IDENTITY = "supabase";
    const before = await stored();
    const { file, compiled } = await introspected();
    expect(file).toContain("auth.uid()");
    expect(file).not.toContain("cora.uid()");
    expect((await planPolicyPush(queryable(db), compiled, { adminRoleAvailable: false })).replace).toEqual([]);
    await ensureTablePolicies(queryable(db), compiled, undefined, { adminRoleAvailable: false });
    expect(await stored()).toEqual(before);
    expect(await asSupabaseClient()).toEqual([{ id: 1 }, { id: 2 }]);
});

it("stops before it rewrites them where that identity is not declared", async () => {
    const before = await stored();
    const { compiled } = await introspected();
    await expect(ensureTablePolicies(queryable(db), compiled, undefined, { adminRoleAvailable: false })).rejects.toThrow("identity: \"supabase\"");
    expect(await stored()).toEqual(before);
    expect(await asSupabaseClient()).toEqual([{ id: 1 }, { id: 2 }]);
    const found = await rewrittenSupabasePolicies(queryable(db), compiled);
    expect(found).toEqual([{ table: "public.teams", name: "create own" }, { table: "public.teams", name: "read own" }]);
    expect(rewrittenSupabasePolicyLines(found).join("\n")).toContain("public.teams → \"create own\"");
});

it("goes on moving the policies Corabase itself wrote on its auth.uid() from before 1.0", async () => {
    await db.exec(`DROP POLICY "read own" ON teams; DROP POLICY "create own" ON teams; DROP FUNCTION auth.uid();
        CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.uid', true) $$;
        CREATE POLICY "read own" ON teams FOR SELECT USING (created_by::text = auth.uid());`);
    const { compiled } = await introspected();
    await ensureTablePolicies(queryable(db), compiled, undefined, { adminRoleAvailable: false });
    expect(await stored()).toEqual([expect.objectContaining({ polname: "read own", using: expect.stringContaining("cora.uid()") })]);
});
