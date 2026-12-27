/**
 * `cora db migrate` on a database Supabase shares: a migration writes policies
 * that ask which roles requests run as, so those are recorded before it runs.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { planTablePolicies } from "../src/schema/generate-postgres-ddl-logic";
import { REQUEST_ROLE_FUNCTION_SQL, RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { recordRequestRolesBeforePolicies } from "../src/security/record-request-roles";
import { readRecordedRequestRoles } from "../src/security/rls-enforcement";

let db: PGlite;
const run = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;

beforeEach(async () => {
    db = new PGlite();
    await db.exec("CREATE ROLE authenticated NOLOGIN");
    for (const statement of [...RLS_BOOTSTRAP_STATEMENTS, REQUEST_ROLE_FUNCTION_SQL]) await db.exec(statement);
    await db.exec("CREATE TABLE notes (id int PRIMARY KEY); INSERT INTO notes VALUES (1); ALTER TABLE notes ENABLE ROW LEVEL SECURITY; GRANT SELECT ON notes TO authenticated");
});
afterEach(async () => {
    delete process.env.CORABASE_RLS_REQUEST_ROLE;
    delete process.env.CORABASE_RLS_POLICY_TARGET;
    await db.close();
});

it("lets Supabase's clients read what the migration's policies grant, which they refuse until it has run", async () => {
    process.env.CORABASE_RLS_REQUEST_ROLE = "authenticated";
    process.env.CORABASE_RLS_POLICY_TARGET = "requestRole";
    const [plan] = planTablePolicies(compileSchema([defineTable("notes", {
        columns: { id: col.integer().primaryKey() },
        rls: [{ name: "all read", operation: "select", access: "public" }],
        defaultPolicies: false
    })]));
    for (const statement of plan.policyStatements) await db.exec(statement);
    const read = () => db.transaction(async tx => {
        await tx.exec("SET LOCAL ROLE authenticated");
        return (await tx.query("SELECT id FROM notes")).rows;
    });
    // What every client met until the end of the migrate.
    expect(await read()).toEqual([]);
    await recordRequestRolesBeforePolicies(run);
    expect(await read()).toEqual([{ id: 1 }]);
});

it("records nothing for the default role, over another record, or where the default role was granted", async () => {
    await recordRequestRolesBeforePolicies(run);
    expect(await readRecordedRequestRoles(run)).toBeUndefined();

    process.env.CORABASE_RLS_REQUEST_ROLE = "authenticated";
    await db.exec("CREATE ROLE cora_user NOLOGIN; GRANT SELECT ON notes TO cora_user");
    await recordRequestRolesBeforePolicies(run);
    expect(await readRecordedRequestRoles(run)).toBeUndefined();

    await db.exec("REVOKE SELECT ON notes FROM cora_user");
    await recordRequestRolesBeforePolicies(run);
    process.env.CORABASE_RLS_REQUEST_ROLE = "another_role";
    await recordRequestRolesBeforePolicies(run);
    expect(await readRecordedRequestRoles(run)).toEqual(["authenticated"]);
});
