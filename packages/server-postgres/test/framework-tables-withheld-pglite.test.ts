/**
 * The request role holds nothing on a framework table, whatever left it there.
 *
 * `cora db push` of 0.40 to 0.43 granted `cora_user` SELECT, INSERT, UPDATE and
 * DELETE on `cora.webhooks`, `roles`, `storage_policies`, `cron_jobs` and
 * `table_meta`, and only a provisioning boot took them back. With
 * `CORABASE_PROVISION=false` they stayed: a function running `getSql(c)` for an
 * ordinary user read the webhook secrets. The grant's list of tables to leave
 * out, the non-provisioning boot's refusal and `cora doctor --database` all ask
 * the same question, so all three missed them.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { withheldTablesIn } from "@corabase/common";
import { ensureAppRole, findExposedInternalTables, type RawSqlRunner } from "../src/security/rls-enforcement";
import { preflightDatabase } from "../src/security/database-preflight";
import { cliRlsSettings } from "../src/security/rls-settings";

let db: PGlite | undefined;
afterEach(async () => {
    await db?.close();
    db = undefined;
});

/** `table-classification.test.ts` holds this list to what the sources create. */
const FRAMEWORK = [...withheldTablesIn("cora")];

/** Every framework table, open to the request role as an older push left it. */
async function openedDatabase(): Promise<{ run: RawSqlRunner; pg: PGlite }> {
    const pg = db = new PGlite();
    await pg.exec(`
        CREATE SCHEMA cora;
        CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
        GRANT USAGE ON SCHEMA public, cora TO cora_user;
        ${FRAMEWORK.map(table => `CREATE TABLE cora."${table}" (key text, value text);`).join("\n")}
        CREATE TABLE public.webhooks (id int);
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, cora TO cora_user;
    `);
    return { pg, run: async text => (await pg.query<Record<string, unknown>>(text)).rows };
}

const heldInCora = async (run: RawSqlRunner): Promise<string[]> => (await run(`
    SELECT c.relname AS name FROM pg_class c
    WHERE c.relnamespace = 'cora'::regnamespace AND c.relkind = 'r'
      AND has_table_privilege('cora_user', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    ORDER BY 1`)).map(row => String(row.name));

describe("framework tables an older release left open", () => {
    it("are closed by the grants a push and a provisioning boot run", async () => {
        const { run } = await openedDatabase();
        expect(await heldInCora(run)).toContain("webhooks");
        await ensureAppRole(run, ["public", "cora"], { role: "cora_user" });
        expect(await heldInCora(run)).toEqual([]);
        // The project's own table of the same name is untouched.
        const [own] = await run("SELECT has_table_privilege('cora_user', 'public.webhooks', 'SELECT') AS ok");
        expect(own.ok).toBe(true);
    });

    it("are what a boot that provisions nothing refuses on", async () => {
        const { run } = await openedDatabase();
        const exposed = await findExposedInternalTables(run, ["public", "cora"]);
        expect(exposed).toEqual(expect.arrayContaining(["cora.webhooks", "cora.roles", "cora.storage_policies", "cora.cron_jobs", "cora.table_meta", "cora.sql_files"]));
        expect(exposed).toHaveLength(FRAMEWORK.length);
    });

    it("fail `cora doctor --database`, whose SQL closes them", async () => {
        const { run, pg } = await openedDatabase();
        const preflight = async () => (await preflightDatabase(run, cliRlsSettings(undefined), { schemas: ["public", "cora"], managedTables: [{ schema: "public", table: "webhooks" }] }))
            .find(finding => finding.check.startsWith("Framework tables open"));
        const finding = await preflight();
        expect(finding?.level).toBe("fail");
        expect(finding?.detail).toContain("cora.webhooks");
        expect(finding?.detail).not.toContain("public.webhooks");
        await pg.exec(finding?.sql ?? "");
        expect(await heldInCora(run)).toEqual([]);
        expect(await preflight()).toBeUndefined();
    });
});
