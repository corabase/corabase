/**
 * Where a database has no live admin switch, the server-or-admin policies are
 * `TO public`, and true for any session that sets no Corabase identity. Doctor
 * compared them with the declared ones, found them equal, and said nothing of
 * the other roles that read every row through them.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { rolesPastAdminPolicies } from "../src/schema/doctor-policy-checks";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { queryable } from "./helpers/adopted-database";

const tables = compileSchema([defineTable("teams", {
    columns: { id: col.integer().primaryKey(), owner: col.text() },
    rls: [{ name: "own", operation: "select", using: "owner = cora.uid()" }]
})]);

describe("roles that pass the server's own policies", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
        await db.exec(`
            CREATE TABLE teams (id int PRIMARY KEY, owner text); INSERT INTO teams VALUES (1, 'ada'); ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
            CREATE ROLE reporting; CREATE ROLE backups BYPASSRLS; CREATE ROLE bystander; GRANT SELECT ON teams TO reporting, backups;`);
    });
    afterEach(() => db.close());

    const readAs = async (role: string): Promise<number> => {
        await db.exec(`SET ROLE ${role}`);
        const { rows } = await db.query("SELECT id FROM teams");
        await db.exec("RESET ROLE");
        return rows.length;
    };

    it("are named when those policies are for everybody", async () => {
        const { failures } = await ensureTablePolicies(queryable(db), tables, undefined, { adminRoleAvailable: false });
        expect(failures).toEqual([]);
        expect(await readAs("reporting")).toBe(1);
        expect([...await rolesPastAdminPolicies(queryable(db), tables)]).toEqual([["reporting", ["public.teams"]]]);
    });

    it("are no Supabase client's, whose requests switch role first", async () => {
        await db.exec(`
            CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
            CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE authenticator LOGIN NOINHERIT IN ROLE anon, authenticated;
            GRANT SELECT ON teams TO anon, authenticated; REVOKE SELECT ON teams FROM reporting;`);
        const beside = process.env.CORABASE_RLS_IDENTITY;
        process.env.CORABASE_RLS_IDENTITY = "supabase";
        try {
            for (const adminRoleAvailable of [false, true]) {
                const { failures } = await ensureTablePolicies(queryable(db), tables, undefined, { adminRoleAvailable });
                expect(failures).toEqual([]);
                expect(await readAs("anon")).toBe(0);
                expect(await readAs("authenticated")).toBe(0);
                expect([...await rolesPastAdminPolicies(queryable(db), tables)]).toEqual([]);
            }
            // An administrator still reads it through Corabase, and the server as itself.
            await ensureTablePolicies(queryable(db), tables, undefined, { adminRoleAvailable: false });
            await db.exec("ALTER TABLE teams FORCE ROW LEVEL SECURITY; SET app.user_id = 'service'; SET app.user_roles = 'admin'");
            expect(await readAs("authenticated")).toBe(1);
        } finally {
            if (beside === undefined) delete process.env.CORABASE_RLS_IDENTITY;
            else process.env.CORABASE_RLS_IDENTITY = beside;
        }
    });

    it("are none when those policies are for Corabase's admin role", async () => {
        await db.exec("DO $$ BEGIN CREATE ROLE cora_admin; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
        const { failures } = await ensureTablePolicies(queryable(db), tables, undefined, { adminRoleAvailable: true });
        expect(failures).toEqual([]);
        expect(await readAs("reporting")).toBe(0);
        expect([...await rolesPastAdminPolicies(queryable(db), tables)]).toEqual([]);
    });
});
