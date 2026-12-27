/**
 * Beside Supabase (`rls.identity: "supabase"`) a session of Supabase's API has
 * no Corabase user, as the server has none. The policies of the declared tables
 * tell them apart by the role a client switched to; these are the places that
 * wrote the test themselves, or read the setting from somewhere else.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, database, declaredRlsPolicyShape, defineTable, defineView, rel, resetDeclaredResources } from "@corabase/types";
import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { planSchema } from "../src/schema/plan/plan-schema";
import { renderViewsDdl } from "../src/schema/plan/render-ddl";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { assertPolicyShapeDeclared, assertServerRunsAsItsLogin } from "../src/security/policy-shape-checks";
import { resolveRlsSettings } from "../src/security/rls-settings";
import { queryable } from "./helpers/adopted-database";

const ROLES = "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE reporting;";
let db: PGlite;

beforeEach(async () => {
    db = new PGlite();
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec(ROLES);
});
afterEach(async () => {
    delete process.env.CORABASE_RLS_IDENTITY;
    resetDeclaredResources();
    await db.close();
});

const readAs = async (role: string, relation: string): Promise<number | string> => {
    await db.exec(`SET ROLE ${role}`);
    try {
        return (await db.query(`SELECT * FROM ${relation}`)).rows.length;
    } catch (error) {
        return String(error);
    } finally {
        await db.exec("RESET ROLE");
    }
};

describe("a materialized view", () => {
    const schema = () => compileSchema([
        defineTable("secrets", { columns: { id: col.integer().primaryKey(), v: col.text() }, rls: "admin-only" }),
        defineView("totals", { columns: { id: col.integer().primaryKey(), v: col.text() }, materialized: true, query: "SELECT id, v FROM secrets" })
    ]);
    const viewsDdl = () => renderViewsDdl(planSchema(schema()));

    beforeEach(() => db.exec(`
        CREATE TABLE secrets (id int PRIMARY KEY, v text); INSERT INTO secrets VALUES (1, 'x');
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;`));

    it("serves the server and no Supabase client, and its stored rows nobody", async () => {
        process.env.CORABASE_RLS_IDENTITY = "supabase";
        await db.exec(viewsDdl());
        expect((await db.query("SELECT * FROM totals")).rows).toHaveLength(1);
        for (const role of ["anon", "authenticated"]) {
            expect(await readAs(role, "totals")).toBe(0);
            expect(await readAs(role, "totals_rebase_rows")).toContain("permission denied");
        }
    });

    it("is created again once the identity is declared, and only then", async () => {
        await db.exec(viewsDdl());
        expect(await readAs("anon", "totals")).toBe(1);
        const oid = async () => (await db.query("SELECT 'totals'::regclass::oid AS oid")).rows[0];
        const first = await oid();
        await db.exec(viewsDdl());
        expect(await oid()).toEqual(first);
        process.env.CORABASE_RLS_IDENTITY = "supabase";
        await db.exec(viewsDdl());
        expect(await readAs("anon", "totals")).toBe(0);
    });
});

it("a link table on a named database follows that database's declaration", async () => {
    const legacy = database("legacy", { rls: { identity: "supabase" } });
    const tags = defineTable("tags", { database: legacy, columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
    const posts = defineTable("posts", {
        database: legacy, columns: { id: col.integer().primaryKey() }, relations: { tags: rel.manyToMany(() => tags) }, rls: "admin-only"
    });
    await db.exec(`
        CREATE TABLE posts (id int PRIMARY KEY); CREATE TABLE tags (id int PRIMARY KEY);
        CREATE TABLE posts_tags (post_id int, tag_id int, PRIMARY KEY (post_id, tag_id));
        INSERT INTO posts VALUES (1); INSERT INTO tags VALUES (1); INSERT INTO posts_tags VALUES (1, 1);
        GRANT ALL ON posts, tags, posts_tags TO anon;`);
    const { failures } = await ensureTablePolicies(queryable(db), compileSchema([posts, tags]), undefined, { adminRoleAvailable: false });
    expect(failures).toEqual([]);
    const { rows } = await db.query("SELECT 1 FROM pg_policies WHERE tablename = 'posts_tags'");
    expect(rows.length).toBeGreaterThan(0);
    for (const table of ["posts", "tags", "posts_tags"]) expect([table, await readAs("anon", table)]).toEqual([table, 0]);
});

describe("the boot", () => {
    it("refuses an identity given only in the driver's code, which no policy would follow", () => {
        const declared = declaredRlsPolicyShape();
        expect(() => assertPolicyShapeDeclared(resolveRlsSettings({ identity: "supabase" }), declared)).toThrow("identity: \"supabase\"");
        expect(() => assertPolicyShapeDeclared(resolveRlsSettings(undefined), declared)).not.toThrow();
        // It only adds settings to a request: no policy depends on it.
        expect(() => assertPolicyShapeDeclared(resolveRlsSettings({ identity: () => [] }), declared)).not.toThrow();
        process.env.CORABASE_RLS_IDENTITY = "supabase";
        expect(() => assertPolicyShapeDeclared(resolveRlsSettings({ identity: "supabase" }), declaredRlsPolicyShape())).not.toThrow();
    });

    it("refuses a login that switches role as it connects, unless that role skips the policies", async () => {
        const run = async (text: string) => (await db.query<Record<string, unknown>>(text)).rows;
        const held = { superuser: false, bypassRLS: false, ownsTables: false };
        await expect(assertServerRunsAsItsLogin(run, held)).resolves.toBeUndefined();
        await db.exec("SET ROLE reporting");
        await expect(assertServerRunsAsItsLogin(run, held)).rejects.toThrow("switches to the role \"reporting\"");
        await expect(assertServerRunsAsItsLogin(run, { ...held, ownsTables: true })).resolves.toBeUndefined();
    });
});
