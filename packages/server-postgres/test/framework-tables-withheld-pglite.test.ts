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
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { withheldTablesIn } from "@corabase/common";
import { logger } from "@corabase/server";
import { appRoleSetupInstructions, ensureAppRole, ensureAppRoleGrants, findExposedInternalTables, type RawSqlRunner } from "../src/security/rls-enforcement";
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

    it("are named, with the SQL, when the connection may not take the grant back", async () => {
        const { run, pg } = await openedDatabase();
        // A role that holds the tables without owning them: Postgres answers
        // its REVOKE with a warning and changes nothing.
        await pg.exec(`
            CREATE ROLE few_rights;
            GRANT cora_user TO few_rights;
            GRANT USAGE, CREATE ON SCHEMA public, cora TO few_rights;
            GRANT ALL ON ALL TABLES IN SCHEMA cora TO few_rights;
            SET ROLE few_rights;
        `);
        const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        try {
            await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
            const said = warn.mock.calls.map(([message]) => String(message)).join("\n");
            expect(said).toContain('REVOKE ALL ON "cora"."webhooks" FROM cora_user;');

            await pg.exec("RESET ROLE");
            await pg.exec(said.split("\n").filter(line => line.trim().startsWith("REVOKE")).join("\n"));
            expect(await heldInCora(run)).toEqual([]);
            warn.mockClear();
            await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it("are not opened by the SQL an administrator is asked to run", async () => {
        const { run, pg } = await openedDatabase();
        await ensureAppRole(run, ["public", "cora"], { role: "cora_user" });
        await pg.exec("CREATE TABLE cora.projects (id int); CREATE VIEW cora.mine AS SELECT 1 AS id;");
        // What `cora db provision --print` prints, and a boot that may not make the role.
        const instructions = appRoleSetupInstructions("postgres", ["public", "cora"]);
        await pg.exec(instructions.slice(instructions.indexOf("\n\n")));
        expect(await heldInCora(run)).toEqual(["projects"]);
        const [own] = await run("SELECT has_table_privilege('cora_user', 'cora.mine', 'SELECT') AS view, has_table_privilege('cora_user', 'public.webhooks', 'SELECT') AS own");
        expect(own).toEqual({ view: true, own: true });
    });

    it("stay closed in that SQL together with the stored rows of a materialized view, in any schema", async () => {
        const { run, pg } = await openedDatabase();
        // Open, as the schema-wide grant an administrator ran before left them.
        await pg.exec(["public", "cora"].map(schema => `
            CREATE MATERIALIZED VIEW ${schema}."sales_rebase_rows" AS SELECT 1 AS id;
            COMMENT ON MATERIALIZED VIEW ${schema}."sales_rebase_rows" IS 'rebase:view-rows:abc';
            CREATE MATERIALIZED VIEW ${schema}.by_hand AS SELECT 1 AS id;
            GRANT SELECT ON ${schema}."sales_rebase_rows" TO cora_user;`).join(""));
        const instructions = appRoleSetupInstructions("postgres", ["public", "cora"]);
        await pg.exec(instructions.slice(instructions.indexOf("\n\n")));

        const readable = await run("SELECT c.oid::regclass::text AS name FROM pg_class c WHERE c.relkind = 'm' AND has_table_privilege('cora_user', c.oid, 'SELECT') ORDER BY 1");
        expect(readable.map(row => row.name)).toEqual(["by_hand", "cora.by_hand"]);
        expect(await heldInCora(run)).toEqual([]);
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
