/**
 * An ALL or UPDATE policy without a `WITH CHECK` is checked by its `USING`.
 * Corabase writes both, so every such policy of an adopted database was
 * planned as a replacement of itself, said to "match no rows".
 */
import { PGlite } from "@electric-sql/pglite";
import { planPolicyPush } from "../src/schema/push-policy-plan";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec(`
        CREATE TABLE docs (id int PRIMARY KEY, owner text, open boolean, address2 text, team__id int, _by text, "createdBy" text, a1b2 int); ALTER TABLE docs ENABLE ROW LEVEL SECURITY;
        CREATE POLICY docs_mine ON docs USING (owner = CURRENT_USER);
        CREATE POLICY docs_edit ON docs FOR UPDATE USING (open);
        CREATE POLICY docs_names ON docs FOR SELECT USING (address2 = 'x' AND team__id = 1 AND _by = 'x' AND "createdBy" = 'x' AND a1b2 > 3 AND CURRENT_DATE > '2020-01-01');
        CREATE POLICY docs_checked ON docs FOR UPDATE USING (open) WITH CHECK (owner = 'x');`);
});
afterEach(async () => { await db.close(); });

const replaced = async (compiled: Awaited<ReturnType<typeof introspectAndPlan>>["compiled"]) =>
    (await planPolicyPush(queryable(db), compiled, { adminRoleAvailable: false })).replace.map(({ policy, why }) => [policy.name, why.length]);

it("replaces none of the policies it has just read", async () => {
    expect(await replaced((await introspectAndPlan(db)).compiled)).toEqual([]);
});

it("replaces one whose check is no longer the declared one", async () => {
    const { compiled } = await introspectAndPlan(db);
    await db.exec(`DROP POLICY docs_checked ON docs; CREATE POLICY docs_checked ON docs FOR UPDATE USING (open);
        DROP POLICY docs_edit ON docs; CREATE POLICY docs_edit ON docs FOR UPDATE USING (NOT open);`);
    expect(await replaced(compiled)).toEqual([["docs_checked", 1], ["docs_edit", 1]]);
});
