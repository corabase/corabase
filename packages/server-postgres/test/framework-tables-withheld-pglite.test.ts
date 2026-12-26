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
import { appRoleSetupInstructions, describeOpenFrameworkTables, ensureAppRole, ensureAppRoleGrants, findExposedInternalTables, findOpenFrameworkTables, type RawSqlRunner } from "../src/security/rls-enforcement";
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
            expect(said).toContain("REVOKE ALL ON cora.webhooks FROM cora_user;");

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

    it("are closed whatever the grant came from, and what is Corabase's to take back is said to be taken", async () => {
        const { run, pg } = await openedDatabase();
        await pg.exec(`
            CREATE ROLE operator;
            GRANT USAGE ON SCHEMA cora TO operator;
            GRANT SELECT ON cora.webhooks TO operator WITH GRANT OPTION;
            GRANT SELECT ON cora.api_keys TO PUBLIC;
            GRANT SELECT (value) ON cora.refresh_tokens TO PUBLIC;
            GRANT UPDATE (value) ON cora.roles TO cora_user;
            SET ROLE operator;
            GRANT SELECT ON cora.webhooks TO PUBLIC, cora_user;
            RESET ROLE;
        `);
        const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        try {
            await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
            expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
            expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringMatching(/every role.*: cora\.api_keys, cora\.refresh_tokens, cora\.webhooks/)]);
            // The other grantor keeps what it was given.
            const [operator] = await run("SELECT has_table_privilege('operator', 'cora.webhooks', 'SELECT WITH GRANT OPTION') AS ok, current_user AS now");
            expect(operator).toEqual({ ok: true, now: "postgres" });
        } finally {
            warn.mockRestore();
        }
    });

    it.each([
        ["another grantor made it", "GRANT SELECT ON cora.webhooks TO operator WITH GRANT OPTION; SET ROLE operator; GRANT SELECT ON cora.webhooks TO PUBLIC; RESET ROLE;", "few_rights", /this connection may not/i, /^SET ROLE operator; REVOKE ALL ON cora\.webhooks FROM PUBLIC; RESET ROLE;$/m],
        ["it is another role's, which the request role inherits", "GRANT operator TO cora_user WITH INHERIT TRUE; GRANT SELECT ON cora.webhooks TO operator;", "postgres", /through "operator".*does not take back/, /^REVOKE ALL ON cora\.webhooks FROM operator;$/m],
        ["that role's name needs quotes", "CREATE ROLE \"My \"\"App\"\"\"; GRANT USAGE ON SCHEMA cora TO \"My \"\"App\"\"\"; GRANT \"My \"\"App\"\"\" TO cora_user WITH INHERIT TRUE; GRANT SELECT ON cora.webhooks TO \"My \"\"App\"\"\";", "postgres", /does not take back/, /^REVOKE ALL ON cora\.webhooks FROM "My ""App""";$/m],
        ["it comes with a membership", "GRANT pg_read_all_data TO cora_user WITH INHERIT TRUE;", "postgres", /through "pg_read_all_data"/, /^REVOKE pg_read_all_data FROM cora_user;$/m]
    ])("say truly why one stays open, with SQL that closes it: %s", async (_why, open, as, reason, sql) => {
        const { run, pg } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        await pg.exec(`CREATE ROLE operator; CREATE ROLE few_rights; GRANT USAGE ON SCHEMA cora TO operator, few_rights; ${open} SET ROLE ${as};`);
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        const said = describeOpenFrameworkTables(await findOpenFrameworkTables(run, ["cora"], "cora_user"), "cora_user", "schema");
        expect(said).toHaveLength(1);
        expect(said[0].reason).toMatch(reason);
        expect(said[0].statements.join("\n")).toMatch(sql);
        await pg.exec(`RESET ROLE; ${said[0].statements.join("\n")}`);
        expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
    });

    /** `op` holds SELECT on the webhooks with the right to pass it on, and did. */
    const passedOn = (op: string): string => `
        CREATE ROLE ${op}; GRANT USAGE ON SCHEMA cora TO ${op};
        GRANT SELECT ON cora.webhooks TO ${op} WITH GRANT OPTION;
        SET ROLE ${op}; GRANT SELECT ON cora.webhooks TO PUBLIC, rep; RESET ROLE;`;

    it.each([
        ["the request role passed its grant on", "GRANT SELECT ON cora.webhooks TO cora_user WITH GRANT OPTION; SET ROLE cora_user; GRANT SELECT ON cora.webhooks TO rep; RESET ROLE;",
            /"cora_user" passed its grant on/, ["REVOKE ALL ON cora.webhooks FROM cora_user CASCADE;"], ["rep"]],
        ["the grantor may not use the schema any more", `${passedOn("op")} REVOKE USAGE ON SCHEMA cora FROM op;`,
            /"op" made the grant and may not use the schema any more/, ["REVOKE GRANT OPTION FOR ALL ON cora.webhooks FROM op CASCADE;"], ["rep"]],
        ["the grantor became a superuser", `${passedOn("op")} ALTER ROLE op SUPERUSER;`,
            /"op" made the grant and counts as the owner by now/, ["BEGIN; ALTER TABLE cora.webhooks OWNER TO op; ALTER TABLE cora.webhooks OWNER TO postgres; REVOKE ALL ON cora.webhooks FROM PUBLIC; COMMIT;"], []],
        ["the grantor became a member of the owner", `CREATE ROLE own; GRANT USAGE ON SCHEMA cora TO own; ALTER TABLE cora.webhooks OWNER TO own; ${passedOn("op")} GRANT own TO op;`,
            /"op" made the grant and counts as the owner by now/, ["BEGIN; ALTER TABLE cora.webhooks OWNER TO op; ALTER TABLE cora.webhooks OWNER TO own; REVOKE ALL ON cora.webhooks FROM PUBLIC; COMMIT;"], []],
        ["the grantor that cannot had it from another", `CREATE ROLE first; GRANT USAGE ON SCHEMA cora TO first; GRANT SELECT ON cora.webhooks TO first WITH GRANT OPTION;
            CREATE ROLE op; SET ROLE first; GRANT SELECT ON cora.webhooks TO op WITH GRANT OPTION; RESET ROLE; GRANT USAGE ON SCHEMA cora TO op;
            SET ROLE op; GRANT SELECT ON cora.webhooks TO PUBLIC; RESET ROLE; REVOKE USAGE ON SCHEMA cora FROM op;`,
            /"op" made the grant and may not use/, ["REVOKE GRANT OPTION FOR ALL ON cora.webhooks FROM first CASCADE;"], ["op"]]
    ])("print SQL that closes it, and what that takes away, where %s", async (_why, open, reason, statements, takes) => {
        const { run, pg } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        await pg.exec(`CREATE ROLE rep; GRANT USAGE ON SCHEMA cora TO rep; ${open}`);
        const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        try {
            await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
            expect(warn.mock.calls.map(([message]) => String(message)).join("\n")).toContain(statements[0]);
        } finally {
            warn.mockRestore();
        }
        const can = async (role: string) => (await run(`SELECT has_table_privilege('${role}', 'cora.webhooks', 'SELECT') AS ok`))[0].ok;
        // Theirs is not taken without somebody deciding to.
        for (const role of takes) expect(await can(role)).toBe(true);
        const said = describeOpenFrameworkTables(await findOpenFrameworkTables(run, ["cora"], "cora_user"), "cora_user", "schema");
        expect(said).toHaveLength(1);
        expect(said[0].reason).toMatch(reason);
        for (const role of takes) expect(said[0].reason).toContain(`takes away what "${role}" got that way`);
        if (takes.length === 0) {
            expect(said[0].reason).not.toContain("takes away");
            expect(said[0].reason).toContain(`"op"'s own grants on them become the owner's; grant them again by name if it needs them`);
            expect(said[0].reason).toContain("which then both need CREATE on the schema");
        }
        expect(said[0].statements).toEqual(statements);
        await pg.exec(said[0].statements.join("\n"));
        expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
        for (const role of takes) expect(await can(role)).toBe(false);
        if (takes.length === 0) expect(await can("rep")).toBe(true);
    });

    it("run as said by a role that is no superuser: once both roles have CREATE on the schema, not before", async () => {
        const { run, pg } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        await pg.exec(`CREATE ROLE rep; CREATE ROLE own; CREATE ROLE dba; GRANT USAGE ON SCHEMA cora TO own, dba; ALTER TABLE cora.webhooks OWNER TO own; ${passedOn("op")} GRANT own TO op; GRANT own, op TO dba;`);
        const [{ statements }] = describeOpenFrameworkTables(await findOpenFrameworkTables(run, ["cora"], "cora_user"), "cora_user", "schema");
        const asDba = async () => {
            await pg.exec("SET ROLE dba");
            try {
                await pg.exec(statements.join("\n"));
            } finally {
                await pg.exec("ROLLBACK");
                await pg.exec("RESET ROLE");
            }
        };
        await expect(asDba()).rejects.toThrow(/permission denied for schema cora/);
        await pg.exec("GRANT CREATE ON SCHEMA cora TO own, op");
        await asDba();
        expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
        // What the text warns of: op's own grant went to the owner.
        await pg.exec("REVOKE own FROM op");
        const [now] = await run("SELECT has_table_privilege('op', 'cora.webhooks', 'SELECT') AS op, has_table_privilege('rep', 'cora.webhooks', 'SELECT') AS rep, pg_get_userbyid(relowner)::text AS owner FROM pg_class WHERE oid = 'cora.webhooks'::regclass");
        expect(now).toEqual({ op: false, rep: true, owner: "own" });
    });

    it.each([["\"a%b\""], ["\"%s %I\""], ["\"Op's \"\"x\"\"\""]])("are closed, and named with SQL that runs, when the grantor is called %s", async (op) => {
        const { run, pg } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        await pg.exec(`CREATE ROLE rep; CREATE ROLE few_rights; GRANT USAGE ON SCHEMA cora TO few_rights; ${passedOn(op)}`);
        const [{ grants: [grant] }] = await findOpenFrameworkTables(run, ["cora"], "cora_user");
        expect(grant.statement).toBe(`SET ROLE ${op}; REVOKE ALL ON cora.webhooks FROM PUBLIC; RESET ROLE;`);
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
    });

    it("say how a role without a superuser gives itself the switch to the grantor", async () => {
        const { run, pg } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        // As on RDS and Neon: the admin made the role and may grant it, and is not a member with SET.
        await pg.exec(`CREATE ROLE rep; CREATE ROLE managed CREATEROLE; GRANT USAGE ON SCHEMA cora TO managed; ${passedOn("op")} GRANT op TO managed WITH ADMIN TRUE, SET FALSE, INHERIT FALSE; SET ROLE managed;`);
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        const [said] = describeOpenFrameworkTables(await findOpenFrameworkTables(run, ["cora"], "cora_user"), "cora_user", "schema");
        const give = "GRANT op TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;";
        expect(said.reason).toBe(`This connection may not take that back. Run this as a superuser or a role that may switch to "op" (one with ADMIN on it gets that with ${give}):`);
        await pg.exec(give);
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user" });
        await pg.exec("RESET ROLE");
        expect(await findOpenFrameworkTables(run, ["cora"], "cora_user")).toEqual([]);
    });

    it("are left to the operator, in those words, where the operator makes the grants", async () => {
        const { run } = await openedDatabase();
        await ensureAppRoleGrants(run, ["cora"], { role: "cora_user", mode: "none" });
        const said = describeOpenFrameworkTables(await findOpenFrameworkTables(run, ["cora"], "cora_user"), "cora_user", "none");
        expect(said).toHaveLength(1);
        expect(said[0].reason).toContain('rls.grants is "none"');
        expect(said[0].statements).toContain("REVOKE ALL ON cora.webhooks FROM cora_user;");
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
