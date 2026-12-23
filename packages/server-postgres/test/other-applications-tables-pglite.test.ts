/**
 * A table of another application in a shared database is not Corabase's
 * because it is called `jobs`.
 *
 * Corabase's tables of these names are in `cora`, and the auth ones beside an
 * auth table with a schema of its own. The close of PUBLIC's grants went by the
 * bare name in every schema: as a superuser it took `public.jobs` away from the
 * application that owns it, and as a plain role it ended every push with exit 1
 * and a REVOKE for somebody else's table. A boot with provisioning off refused
 * to start over it, and `cora doctor --database` failed.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { compileTables } from "@corabase/common";
import { col, defineAuthTable } from "@corabase/types";
import { logger } from "@corabase/server";
import { AUTH_TABLES_BESIDE_ACCOUNTS } from "../../server/src/services/webhook-service";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { AUTH_SCHEMA_TABLES } from "../src/auth/schema-version";
import { preflightDatabase } from "../src/security/database-preflight";
import { ensureAppRole, findExposedGrants, findExposedInternalTables, findOpenFrameworkTables, type RawSqlRunner } from "../src/security/rls-enforcement";
import { cliRlsSettings } from "../src/security/rls-settings";

let pg: PGlite;
let warn: jest.SpiedFunction<typeof logger.warn>;
const run: RawSqlRunner = async text => (await pg.query<Record<string, unknown>>(text)).rows;
const relacl = async (): Promise<unknown> => await run(
    "SELECT oid::regclass::text AS name, relacl::text AS acl FROM pg_class WHERE relname IN ('jobs', 'branches', 'api_keys') AND relkind = 'r' ORDER BY 1");
const doctor = async (schemas: string[], managedTables: { schema: string; table: string }[], authSchema?: string) =>
    (await preflightDatabase(run, cliRlsSettings(undefined), { schemas, managedTables, authSchema })).find(({ check }) => check.startsWith("Framework tables open"));

beforeEach(async () => {
    pg = new PGlite();
    warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    await pg.exec(`
        CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
        CREATE ROLE deployer CREATEROLE;
        GRANT cora_user TO deployer WITH ADMIN OPTION;
        CREATE SCHEMA cora AUTHORIZATION deployer;
        GRANT CREATE ON SCHEMA public TO deployer;
    `);
});
afterEach(async () => {
    warn.mockRestore();
    await pg.close();
});

describe.each(["postgres", "deployer"])("another application's tables, with Corabase connected as %s", (connection) => {
    beforeEach(async () => {
        await pg.exec(`
            CREATE ROLE shop;
            CREATE TABLE public.jobs (id int); CREATE TABLE public.branches (id int); CREATE TABLE public.api_keys (id int, label text);
            ALTER TABLE public.jobs OWNER TO shop; ALTER TABLE public.branches OWNER TO shop; ALTER TABLE public.api_keys OWNER TO shop;
            GRANT SELECT ON public.jobs, public.branches TO PUBLIC;
            GRANT REFERENCES ON public.api_keys TO PUBLIC; GRANT SELECT (id) ON public.api_keys TO PUBLIC;
            SET ROLE ${connection};
            CREATE TABLE public.posts (id int);
        `);
    });

    it("keep every grant, and are neither warned about, nor refused, nor failed", async () => {
        const before = await relacl();
        await ensureAppRole(run, ["public", "cora"], { role: "cora_user", declaredTables: [{ schema: "public", table: "posts" }] });
        expect(await relacl()).toEqual(before);
        expect(warn.mock.calls).toEqual([]);
        // What a push and a migrate end with exit 1 on.
        expect(await findOpenFrameworkTables(run, ["public", "cora"], "cora_user")).toEqual([]);
        // What a boot with provisioning off refuses on.
        expect(await findExposedInternalTables(run, ["public", "cora"], "cora_user", [{ schema: "public", table: "posts" }])).toEqual([]);
        expect(await doctor(["public", "cora"], [{ schema: "public", table: "posts" }])).toBeUndefined();
    });

    it("are still kept from the request role itself, as before, with SQL that leaves PUBLIC's grant", async () => {
        await pg.exec("RESET ROLE; GRANT SELECT ON public.jobs TO cora_user");
        const exposed = await findExposedInternalTables(run, ["public", "cora"], "cora_user");
        expect(exposed).toEqual(["public.jobs"]);
        const [open] = await findExposedGrants(run, exposed, "cora_user");
        expect(open.grants.map(({ statement }) => statement)).toEqual(["REVOKE ALL ON public.jobs FROM cora_user;"]);
    });

    it("are not refused where the request role owns one, which no REVOKE ends", async () => {
        await pg.exec("RESET ROLE; ALTER TABLE public.jobs OWNER TO cora_user; GRANT SELECT ON public.jobs TO shop; GRANT SELECT (id) ON public.jobs TO cora_user");
        expect(await findExposedInternalTables(run, ["public", "cora"], "cora_user")).toEqual([]);
        expect(await doctor(["public", "cora"], [])).toBeUndefined();
    });
});

describe("the auth tables beside an auth table with a schema of its own", () => {
    const [members] = compileTables([defineAuthTable("members", { schema: "crm", columns: { id: col.uuid().primaryKey().defaultRandom() }, rls: "admin-only" })]);

    beforeEach(async () => {
        await pg.exec("CREATE SCHEMA crm");
        await ensureAuthTablesExist(drizzle(pg), members);
        // The application's own, in the same schema.
        await pg.exec("CREATE TABLE crm.jobs (id int); GRANT USAGE ON SCHEMA crm TO cora_user; GRANT SELECT ON crm.jobs, crm.refresh_tokens TO PUBLIC");
        warn.mockClear();
    });

    it("are the ones that count as Corabase's there", async () => {
        const created = await run("SELECT relname AS name FROM pg_class WHERE relnamespace = 'crm'::regnamespace AND relkind = 'r' AND relname NOT IN ('members', 'jobs') ORDER BY 1");
        expect(created.map(({ name }) => name)).toEqual([...AUTH_SCHEMA_TABLES].sort());
        // What a webhook on every table leaves out there.
        expect([...AUTH_TABLES_BESIDE_ACCOUNTS].sort()).toEqual([...AUTH_SCHEMA_TABLES].sort());
    });

    it("are refused and failed when a caller can read them, with SQL that closes them, and a `jobs` there is not", async () => {
        const declared = [{ schema: "crm", table: "members" }];
        const exposed = await findExposedInternalTables(run, ["public", "cora", "crm"], "cora_user", declared, "crm");
        expect(exposed).toEqual(["crm.refresh_tokens"]);
        const finding = await doctor(["public", "cora", "crm"], declared, "crm");
        expect(finding?.detail).toContain("crm.refresh_tokens");
        expect(finding?.detail).not.toContain("crm.jobs");
        // Which is so: the next test.
        expect(finding?.detail).toContain("`cora db push`, or a boot that provisions, takes that back; so does the SQL below.");
        await pg.exec(finding?.sql ?? "");
        expect(await doctor(["public", "cora", "crm"], declared, "crm")).toBeUndefined();
        const [jobs] = await run("SELECT has_table_privilege('cora_user', 'crm.jobs', 'SELECT') AS ok");
        expect(jobs.ok).toBe(true);
    });

    const reaches = async (table: string) => (await run(`SELECT has_table_privilege('cora_user', '${table}', 'SELECT') AS ok`))[0].ok;

    // A boot names the auth table's schema among those it grants on; a push grants on `public` and `cora` alone.
    it.each([["a boot", ["public", "cora", "crm"]], ["a push", ["public", "cora"]]])("are closed by %s, which says so, and grants nothing it did not before", async (_by, schemas) => {
        const options = { role: "cora_user", declaredTables: [{ schema: "crm", table: "members" }], authSchema: "crm" };
        await ensureAppRole(run, schemas, options);
        expect(await reaches("crm.refresh_tokens")).toBe(false);
        expect(await reaches("crm.jobs")).toBe(true);
        expect(await reaches("crm.members")).toBe(schemas.includes("crm"));
        expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringMatching(/Took back a grant to PUBLIC.*: crm\.refresh_tokens\./)]);
        expect(await findOpenFrameworkTables(run, schemas, "cora_user", options)).toEqual([]);
    });

    it("are named so that the SQL runs, in a schema whose name needs quotes", async () => {
        await pg.exec("ALTER SCHEMA crm RENAME TO \"My CRM\"");
        const options = { role: "cora_user", declaredTables: [{ schema: "My CRM", table: "members" }], authSchema: "My CRM" };
        const [open] = await findOpenFrameworkTables(run, ["public", "cora"], "cora_user", options);
        const statements = open.grants.map(({ statement }) => statement);
        expect(statements).toEqual(["REVOKE ALL ON \"My CRM\".refresh_tokens FROM PUBLIC;"]);
        await pg.exec(statements.join("\n"));
        expect(await findOpenFrameworkTables(run, ["public", "cora"], "cora_user", options)).toEqual([]);
    });

    it("are named with the SQL where the connection may not close them, and left alone where the project declares one", async () => {
        const options = { role: "cora_user", declaredTables: [{ schema: "crm", table: "members" }], authSchema: "crm" };
        await pg.exec("SET ROLE deployer");
        await ensureAppRole(run, ["public", "cora"], options);
        expect(warn.mock.calls.map(([message]) => String(message)).join("\n")).toContain("REVOKE ALL ON crm.refresh_tokens FROM PUBLIC;");
        // What a push and a migrate end with exit 1 on: not on the application's own table, whoever was granted it.
        await pg.exec("RESET ROLE; GRANT SELECT ON crm.jobs TO cora_user");
        expect((await findOpenFrameworkTables(run, ["public", "cora"], "cora_user", options)).map(({ name }) => name)).toEqual(["crm.refresh_tokens"]);

        await ensureAppRole(run, ["public", "cora"], { ...options, declaredTables: [...options.declaredTables, { schema: "crm", table: "refresh_tokens" }] });
        expect(await reaches("crm.refresh_tokens")).toBe(true);
    });
});

describe("another application's `refresh_tokens`", () => {
    it("is not altered by the boot that brings the auth tables up to date", async () => {
        await pg.exec("CREATE TABLE public.refresh_tokens (id int PRIMARY KEY, token text, created_at timestamptz); INSERT INTO public.refresh_tokens VALUES (1, 't', now())");
        const [members] = compileTables([defineAuthTable("users", { columns: { id: col.uuid().primaryKey().defaultRandom() }, rls: "admin-only" })]);
        await ensureAuthTablesExist(drizzle(pg), members);
        expect(await run("SELECT to_regclass('cora.refresh_tokens') IS NOT NULL AS ok")).toEqual([{ ok: true }]);
        const columns = await run("SELECT attname AS name FROM pg_attribute WHERE attrelid = 'public.refresh_tokens'::regclass AND attnum > 0 ORDER BY attnum");
        expect(columns.map(({ name }) => name)).toEqual(["id", "token", "created_at"]);
    });
});
