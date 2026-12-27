/**
 * Corabase beside a Supabase app, on its database. The app's policies call
 * Supabase's `auth.uid()`. `cora schema introspect` read that as the name
 * `cora.uid()` had before 1.0, and the first push or boot rewrote the
 * policies: supabase-js then got none of its users' rows.
 */
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { buildTablesMap, generateSchemaModules } from "../src/schema/introspect-db-logic";
import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { classifyTables } from "../src/schema/introspect-db-structure";
import { REQUEST_ROLE_FUNCTION_SQL, RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { rewrittenSupabasePolicies, rewrittenSupabasePolicyLines } from "../src/schema/supabase-policies-kept";
import { recordRequestRoles } from "../src/security/rls-enforcement";
import { queryable } from "./helpers/adopted-database";
import { evaluateSchemaModules } from "./helpers/introspect-generation";

const ADA = "00000000-0000-4000-8000-000000000001";
const BOB = "00000000-0000-4000-8000-0000000000bb";
let db: PGlite;

beforeEach(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE cora_admin NOLOGIN; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC;
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
    for (const statement of [...RLS_BOOTSTRAP_STATEMENTS, REQUEST_ROLE_FUNCTION_SQL]) await db.exec(statement);
    await db.exec(`
        CREATE TABLE teams (id int PRIMARY KEY, created_by uuid NOT NULL); ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
        GRANT ALL ON teams TO authenticated;
        CREATE POLICY "read own" ON teams FOR SELECT USING ((SELECT auth.uid()) = created_by);
        CREATE POLICY "create own" ON teams FOR INSERT TO authenticated WITH CHECK (created_by = auth.uid());
        INSERT INTO teams VALUES (1, '${ADA}');`);
});
afterEach(async () => {
    undeclared();
    await db.close();
});

/** `resources.ts` as `cora schema introspect` prints it beside Supabase, and the request roles a boot or a push then records. */
async function declared(): Promise<void> {
    process.env.CORABASE_RLS_IDENTITY = "supabase";
    process.env.CORABASE_RLS_POLICY_TARGET = "requestRole";
    await recordRequestRoles(async sql => (await db.query<Record<string, unknown>>(sql)).rows, ["anon", "authenticated"]);
}
function undeclared(): void {
    delete process.env.CORABASE_RLS_IDENTITY;
    delete process.env.CORABASE_RLS_POLICY_TARGET;
}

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
async function read(user: string): Promise<unknown[]> {
    await db.exec("BEGIN");
    try {
        await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', true)`);
        return (await db.query("SELECT id FROM teams ORDER BY id")).rows;
    } finally {
        await db.exec("ROLLBACK");
    }
}

/** Ada reads her row and adds another; Bob, who owns none, reads none and adds none in Ada's name. */
async function expectSupabaseClientsServed(): Promise<void> {
    expect(await read(ADA)).toEqual([{ id: 1 }]);
    expect(await read(BOB)).toEqual([]);
    const add = (user: string) => db.transaction(async tx => {
        await tx.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', true); INSERT INTO teams VALUES (2, '${ADA}')`);
        await tx.rollback();
    });
    await expect(add(ADA)).resolves.toBeUndefined();
    await expect(add(BOB)).rejects.toThrow("row-level security");
}

const stored = async () => (await db.query("SELECT polname, pg_get_expr(polqual, polrelid) AS using, pg_get_expr(polwithcheck, polrelid) AS check FROM pg_policy WHERE polname LIKE '%own' ORDER BY 1")).rows;

it("keeps each Supabase user's access, and nobody else's, under the declaration introspection prints", async () => {
    await expectSupabaseClientsServed();
    await declared();
    const { file, compiled } = await introspected();
    expect(file).toContain("auth.uid()");
    expect(file).not.toContain("cora.uid()");
    expect((await ensureTablePolicies(queryable(db), compiled)).failures).toEqual([]);
    await expectSupabaseClientsServed();
    // The table beside it, written by hand: its default admin policies are not the Supabase clients'.
    const byHand = compileSchema([defineTable("teams", {
        columns: { id: col.integer().primaryKey(), created_by: col.uuid().notNull() },
        rls: [
            { name: "read own", operation: "select", using: "created_by = auth.uid()" },
            { name: "create own", operation: "insert", withCheck: "created_by = auth.uid()" }
        ]
    })]);
    expect((await ensureTablePolicies(queryable(db), byHand)).failures).toEqual([]);
    await expectSupabaseClientsServed();
});

it("stops before it rewrites them where that identity is not declared", async () => {
    const before = await stored();
    const { compiled } = await introspected();
    await expect(ensureTablePolicies(queryable(db), compiled)).rejects.toThrow("identity: \"supabase\"");
    expect(await stored()).toEqual(before);
    await expectSupabaseClientsServed();
    const found = await rewrittenSupabasePolicies(queryable(db), compiled);
    expect(found).toEqual([{ table: "public.teams", name: "create own" }, { table: "public.teams", name: "read own" }]);
    expect(rewrittenSupabasePolicyLines(found).join("\n")).toContain("public.teams → \"create own\"");
});

it("stops there too once a run with the declaration has stamped them", async () => {
    await declared();
    const { compiled } = await introspected();
    await ensureTablePolicies(queryable(db), compiled);
    const before = await stored();
    undeclared();
    await expect(ensureTablePolicies(queryable(db), compiled)).rejects.toThrow("identity: \"supabase\"");
    expect(await stored()).toEqual(before);
    await expectSupabaseClientsServed();
});

const ownRows = (using: string, createdBy = col.uuid().notNull()) => compileSchema([defineTable("teams", {
    columns: { id: col.integer().primaryKey(), created_by: createdBy },
    rls: [{ name: "read own", operation: "select", using }],
    defaultPolicies: false
})]);

it("moves one it stamped when the rule is edited to say cora.uid(): the project leaves Supabase", async () => {
    await declared();
    await ensureTablePolicies(queryable(db), ownRows("created_by = auth.uid()"));
    undeclared();
    await ensureTablePolicies(queryable(db), ownRows("created_by::text = cora.uid()"));
    expect(await stored()).toContainEqual(expect.objectContaining({ polname: "read own", using: "((created_by)::text = cora.uid())" }));
});

describe("cora db migrate", () => {
    it("names the way out a database on migrations has: drop them, and migrate again", async () => {
        const { compiled } = await introspected();
        const lines = rewrittenSupabasePolicyLines(await rewrittenSupabasePolicies(queryable(db), compiled), "migrate");
        expect(lines.join("\n")).not.toContain("--allow-destructive");
        for (const line of lines.filter(text => text.includes("DROP POLICY"))) await db.exec(line);
        expect(await stored()).toEqual([]);
        expect((await ensureTablePolicies(queryable(db), compiled)).failures).toEqual([]);
        expect(await stored()).toHaveLength(2);
    });

    it("asks before its first write, and records the request roles before the migrations write policies", () => {
        const source = fs.readFileSync(path.join(__dirname, "../src/cli.ts"), "utf8");
        const migrate = source.slice(source.indexOf("} else if (subcommand === \"migrate\") {"));
        const steps = ["refuseRewrittenSupabasePolicies(", "moveToCoraSchemaForCli(", "recordRequestRolesForMigration(", "withCompatViewsLiftedAt("];
        const at = steps.map(step => migrate.indexOf(step));
        expect(at).not.toContain(-1);
        expect(at).toEqual([...at].sort((a, b) => a - b));
    });
});

it("goes on moving the policies Corabase itself wrote on its auth.uid() from before 1.0", async () => {
    await db.exec(`DROP POLICY "read own" ON teams; DROP POLICY "create own" ON teams; DROP FUNCTION auth.uid();
        CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('app.uid', true) $$;
        CREATE POLICY "read own" ON teams FOR SELECT USING (created_by::text = auth.uid());`);
    const { compiled } = await introspected();
    await ensureTablePolicies(queryable(db), compiled);
    expect(await stored()).toEqual([expect.objectContaining({ polname: "read own", using: expect.stringContaining("cora.uid()") })]);
});
