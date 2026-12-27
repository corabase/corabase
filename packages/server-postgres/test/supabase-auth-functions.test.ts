/**
 * A project that declared `rls.identity: "supabase"` before 0.45, when a rule
 * on `auth.uid()` compiled to `cora.uid()` with a cast. The rule now keeps
 * Supabase's function: on a text column, and on a database with no `auth`
 * schema, Postgres refused the new policy after a boot had dropped the old one.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { REQUEST_ROLE_FUNCTION_SQL, RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { queryable } from "./helpers/adopted-database";

const ADA = "00000000-0000-4000-8000-000000000001";
const BOB = "00000000-0000-4000-8000-0000000000bb";
let db: PGlite;

beforeEach(async () => {
    process.env.CORABASE_RLS_IDENTITY = "supabase";
    db = new PGlite();
    await db.exec("CREATE ROLE authenticated NOLOGIN; CREATE ROLE cora_admin NOLOGIN");
    for (const statement of [...RLS_BOOTSTRAP_STATEMENTS, REQUEST_ROLE_FUNCTION_SQL]) await db.exec(statement);
});
afterEach(async () => {
    delete process.env.CORABASE_RLS_IDENTITY;
    await db.close();
});

/** The table as 0.44 left it: Ada's row, and her policy on `cora.uid()`. */
async function leftBy044(type: "text" | "uuid"): Promise<void> {
    await db.exec(`
        CREATE TABLE teams (id int PRIMARY KEY, created_by ${type} NOT NULL); ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
        GRANT SELECT ON teams TO authenticated;
        CREATE POLICY "read own" ON teams FOR SELECT USING (created_by::text = cora.uid());
        INSERT INTO teams VALUES (1, '${ADA}');`);
}

const teams = (type: "text" | "uuid", using: string) => compileSchema([defineTable("teams", {
    columns: { id: col.integer().primaryKey(), created_by: type === "text" ? col.text().notNull() : col.uuid().notNull() },
    rls: [{ name: "read own", operation: "select", using }]
})]);

/** What a request of Corabase's reads: `identity: "supabase"` gives it Supabase's settings beside its own. */
async function read(user: string): Promise<unknown[]> {
    await db.exec("BEGIN");
    try {
        await db.exec(`SET LOCAL ROLE authenticated; SELECT set_config('app.uid', '${user}', true), set_config('request.jwt.claims', '{"sub":"${user}"}', true)`);
        return (await db.query("SELECT id FROM teams")).rows;
    } finally {
        await db.exec("ROLLBACK");
    }
}

const stored = async () => (await db.query("SELECT polname, pg_get_expr(polqual, polrelid) AS using FROM pg_policy ORDER BY 1")).rows;

it("stops before it drops a policy that a text column cannot take, and takes the rule with a cast", async () => {
    await db.exec("CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC; " +
        "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')::uuid $$");
    await leftBy044("text");
    const before = await stored();
    const refusal = await ensureTablePolicies(queryable(db), teams("text", "created_by = auth.uid()")).catch(String);
    expect(refusal).toContain("public.teams → \"read own\": operator does not exist: text = uuid");
    expect(refusal).toContain("auth.uid()::text");
    expect(await stored()).toEqual(before);
    expect(await read(ADA)).toEqual([{ id: 1 }]);

    expect((await ensureTablePolicies(queryable(db), teams("text", "created_by = auth.uid()::text"))).failures).toEqual([]);
    expect(await read(ADA)).toEqual([{ id: 1 }]);
    expect(await read(BOB)).toEqual([]);
});

it("serves each user their rows on a database with no auth schema, as a laptop or a preview has", async () => {
    await leftBy044("uuid");
    const compiled = teams("uuid", "created_by = auth.uid()");
    expect((await ensureTablePolicies(queryable(db), compiled)).failures).toEqual([]);
    expect(await read(ADA)).toEqual([{ id: 1 }]);
    expect(await read(BOB)).toEqual([]);
    expect((await ensureTablePolicies(queryable(db), compiled)).unchanged).toBe(1);
});

it("leaves an auth schema that is there as it is, and makes none where no rule calls it", async () => {
    await leftBy044("uuid");
    await ensureTablePolicies(queryable(db), teams("uuid", "created_by::text = cora.uid()"));
    const schema = async () => (await db.query("SELECT proname FROM pg_proc WHERE pronamespace = to_regnamespace('auth')")).rows;
    expect((await db.query("SELECT to_regnamespace('auth') AS auth")).rows).toEqual([{ auth: null }]);
    await db.exec("CREATE SCHEMA auth");
    await expect(ensureTablePolicies(queryable(db), teams("uuid", "created_by = auth.uid()"))).rejects.toThrow("function auth.uid() does not exist");
    expect(await schema()).toEqual([]);
});
