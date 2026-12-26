/**
 * After a push, a migrate and a boot in each provisioning mode, the request
 * role holds nothing on a framework table but `cora.users`, which has row-level
 * security — and a database a push of 0.40 to 0.43 left open is closed by the
 * next push or boot, or refused by the boot that provisions nothing.
 *
 * The real CLI and the real server: which tables exist, and who created them in
 * what order against which default privileges, is the thing under test.
 * `framework-tables-withheld-pglite.test.ts` covers every table by name.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import { createServer } from "node:http";
import os from "os";
import path from "path";
import pg from "pg";
import { fileURLToPath } from "url";
import { execa } from "execa";
import { Hono } from "hono";
import { col, defineAuthTable, defineTable, type AnyTableDef } from "@corabase/types";
import { initializeCorabaseBackend } from "@corabase/server";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const monorepoRoot = path.resolve(pkgRoot, "../..");

const notes = defineTable("notes", { columns: { id: col.integer().primaryKey(), body: col.text() }, rls: "admin-only" });
const NOTES_TS = `import { col, defineTable } from "@corabase/types";
export const notes = defineTable("notes", { columns: { id: col.integer().primaryKey(), body: col.text() }, rls: "admin-only" });
`;

/** What `cora db push` of 0.40 to 0.43 ran, and any other framework table there is. */
const OPEN_ALL = "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA cora TO cora_user";

describe("the request role and the framework's tables", () => {
    let container: PgContainer;
    let base: string;
    const clients: pg.Client[] = [];

    beforeAll(async () => {
        container = await startPgContainer();
        base = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-withheld-"));
    }, 60_000);

    afterAll(async () => {
        for (const client of clients) await client.end().catch(() => undefined);
        if (container) await stopPgContainer(container.containerName);
        if (base) fs.rmSync(base, { recursive: true, force: true });
    }, 30_000);

    /** A database of its own, with the project's directory and what the role holds in `cora`. */
    async function project(name: string) {
        const admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${name}`);
        await admin.end();
        const url = container.connectionString.replace("/rebase?", `/${name}?`);
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        clients.push(client);

        const dir = path.join(base, name, "backend");
        fs.mkdirSync(path.join(dir, "schema"), { recursive: true });
        fs.mkdirSync(path.join(dir, "sql"));
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, type: "module" }));
        fs.writeFileSync(path.join(dir, "schema", "index.ts"), NOTES_TS);
        // Creates `cora.sql_files`, which nothing used to take the grant off.
        fs.writeFileSync(path.join(dir, "sql", "001.sql"), "SELECT 1;\n");

        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|PNPM_|pnpm_|NPM_)/i.test(key)));
        const tryCli = async (as: string, ...args: string[]) => {
            const { exitCode, all } = await execa(path.join(monorepoRoot, "node_modules", ".bin", "tsx"), [path.join(pkgRoot, "src", "cli.ts"), ...args], {
                cwd: dir, reject: false, stdin: "ignore", all: true,
                env: { ...env, NO_COLOR: "1", FORCE_COLOR: "0", DATABASE_URL: as, TSX_TSCONFIG_PATH: path.join(monorepoRoot, "tsconfig.typecheck.json") }
            });
            return { exitCode, output: all ?? "" };
        };
        const cli = async (...args: string[]) => {
            const { exitCode, output } = await tryCli(url, ...args);
            expect(exitCode, output).toBe(0);
        };
        const boot = async (mode: "ensure" | "none" | "off", as = url, tables: AnyTableDef[] = [notes]) => {
            const connection = createPostgresDatabaseConnection({ connectionString: as });
            if (mode === "off") vi.stubEnv("CORABASE_PROVISION", "false");
            try {
                const backend = await initializeCorabaseBackend({
                    app: new Hono(), server: createServer(), tables,
                    database: createPostgresAdapter({ connection: connection.db, connectionString: as }),
                    auth: { jwtSecret: "withheld-e2e-secret-withheld-e2e-secret" },
                    ...(mode === "none" ? { provisionSchema: false } : {})
                });
                await backend.shutdown(1000);
            } finally {
                vi.unstubAllEnvs();
                await connection.pool.end().catch(() => undefined);
            }
        };
        const held = async (): Promise<string[]> => (await client.query<{ name: string }>(`
            SELECT c.relname AS name FROM pg_class c
            WHERE c.relnamespace = 'cora'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
              AND has_table_privilege('cora_user', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
              AND NOT (c.relname = 'users' AND c.relrowsecurity)
            ORDER BY 1`)).rows.map(row => row.name);
        const exists = async (table: string) => (await client.query("SELECT to_regclass($1) IS NOT NULL AS ok", [table])).rows[0].ok;
        return { client, url, cli, tryCli, boot, held, exists };
    }

    it("holds nothing after a push and after boots, and a database left open is closed or refused", async () => {
        const { client, cli, boot, held, exists } = await project("withheld_push");
        await cli("db", "push");
        expect(await exists("cora.sql_files")).toBe(true);
        expect(await held()).toEqual([]);

        await boot("ensure");
        expect(await exists("cora.webhooks")).toBe(true);
        expect(await held()).toEqual([]);
        await cli("db", "push");
        expect(await held()).toEqual([]);
        await boot("off");
        expect(await held()).toEqual([]);

        await client.query(OPEN_ALL);
        expect(await held()).toEqual(expect.arrayContaining(["webhooks", "roles", "storage_policies", "cron_jobs", "table_meta", "sql_files"]));
        await expect(boot("off")).rejects.toThrow(/cora\.webhooks/);
        for (const close of [() => cli("db", "push"), () => boot("none"), () => boot("ensure")]) {
            await client.query(OPEN_ALL);
            await close();
            expect(await held()).toEqual([]);
        }
    });

    it("ends a push and a migrate that may not close them with exit 1, everything applied and the SQL last", async () => {
        const { client, url, tryCli, held, exists } = await project("withheld_not_owner");
        await client.query("CREATE ROLE deployer LOGIN PASSWORD 'x' CREATEROLE CREATEDB; ALTER DATABASE withheld_not_owner OWNER TO deployer");
        const as = new URL(url);
        as.username = "deployer";
        as.password = "x";
        const push = await tryCli(as.href, "db", "push");
        expect(push.exitCode, push.output).toBe(0);

        // Made by another role than the one that deploys, and left open by it.
        await client.query("ALTER TABLE cora.sql_files OWNER TO rebase; GRANT ALL ON cora.sql_files TO deployer; GRANT SELECT ON cora.sql_files TO cora_user, PUBLIC");
        await client.query("DROP TABLE public.notes; DELETE FROM cora.schema_meta");
        const left = await tryCli(as.href, "db", "push");
        expect(left.exitCode, left.output).toBe(1);
        expect(await exists("public.notes")).toBe(true);
        expect((await client.query("SELECT 1 FROM cora.schema_meta WHERE key = 'collections_schema_version'")).rows).toHaveLength(1);
        expect(left.output).not.toContain("completed successfully");
        expect(left.output).not.toContain("did not finish");
        const last = left.output.trim().split("\n").slice(-2).map(line => line.trim());
        expect(last).toEqual(["REVOKE ALL ON cora.sql_files FROM PUBLIC;", "REVOKE ALL ON cora.sql_files FROM cora_user;"]);

        await tryCli(as.href, "db", "generate", "init");
        const migrate = await tryCli(as.href, "db", "migrate", "--baseline", fs.readdirSync(path.join(base, "withheld_not_owner", "backend", "drizzle", "migrations"))[0].split("_")[0]);
        expect(migrate.exitCode, migrate.output).toBe(1);
        expect(migrate.output.trim().split("\n").at(-1)?.trim()).toBe(last[1]);

        await client.query(last.join("\n"));
        expect(await held()).toEqual([]);
        const closed = await tryCli(as.href, "db", "push");
        expect(closed.exitCode, closed.output).toBe(0);
    });

    it("takes back what PUBLIC holds and what a third role granted, and leaves another role's grant with the true reason", async () => {
        const { client, url, cli, tryCli, held } = await project("withheld_grantors");
        await cli("db", "push");
        await client.query(`CREATE ROLE reporting; GRANT USAGE ON SCHEMA cora TO reporting; GRANT SELECT ON cora.sql_files TO reporting WITH GRANT OPTION;
            SET ROLE reporting; GRANT SELECT ON cora.sql_files TO PUBLIC, cora_user; RESET ROLE`);
        expect(await held()).toEqual(["sql_files"]);
        const dry = await tryCli(url, "db", "push", "--dry-run");
        expect(dry.exitCode, dry.output).toBe(0);
        expect(dry.output).toContain("cora.sql_files: what PUBLIC was granted");
        expect(dry.output).toContain("cora.sql_files: what cora_user was granted");
        expect(dry.output).not.toMatch(/No changes|ends with exit 1/);
        expect(await held()).toEqual(["sql_files"]);
        const push = await tryCli(url, "db", "push");
        expect(push.exitCode, push.output).toBe(0);
        expect(push.output).toContain("Took back a grant to PUBLIC");
        expect(await held()).toEqual([]);

        expect((await tryCli(url, "db", "push", "--dry-run")).output).toContain("No changes");
        await client.query("GRANT reporting TO cora_user WITH INHERIT TRUE");
        const warned = await tryCli(url, "db", "push", "--dry-run");
        expect(warned.output).toMatch(/ends with exit 1[\s\S]*cora\.sql_files[\s\S]*"cora_user" reaches them through "reporting"[\s\S]*REVOKE ALL ON cora\.sql_files FROM reporting;/);
        expect(warned.output).not.toMatch(/No changes|would take back/);
        const left = await tryCli(url, "db", "push");
        expect(left.exitCode, left.output).toBe(1);
        const end = left.output.slice(left.output.indexOf("applied everything, but"));
        expect(end).toContain('"cora_user" reaches them through "reporting"');
        expect(end).not.toContain("This connection may not");
        const last = left.output.trim().split("\n").at(-1)?.trim() ?? "";
        expect(last).toBe("REVOKE ALL ON cora.sql_files FROM reporting;");
        await client.query(last);
        expect(await held()).toEqual([]);
    });

    /** A database other applications share: `jobs`, `branches` and `api_keys` are common names, and PUBLIC may read theirs. */
    it.each(["superuser", "plain"])("leaves another application's tables of the same names alone, connected as a %s role", async (kind) => {
        const name = `withheld_shared_${kind}`;
        const { client, url, tryCli, boot, held } = await project(name);
        const as = new URL(url);
        if (kind === "plain") {
            await client.query(`CREATE ROLE tenant LOGIN PASSWORD 'x' CREATEROLE CREATEDB; ALTER DATABASE ${name} OWNER TO tenant`);
            // The request roles belong to the server, and another test's push may have made them.
            for (const { rolname } of (await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('cora_user', 'cora_admin', 'cora_user_admin')")).rows) {
                await client.query(`GRANT ${rolname} TO tenant WITH ADMIN TRUE, SET TRUE, INHERIT FALSE`);
            }
            as.username = "tenant";
            as.password = "x";
        }
        await client.query(`CREATE ROLE shop_${kind}; CREATE ROLE shop_reader_${kind};
            CREATE TABLE public.jobs (id int); CREATE TABLE public.branches (id int); CREATE TABLE public.api_keys (id int, label text);
            GRANT SELECT ON public.jobs, public.branches TO PUBLIC; GRANT REFERENCES, SELECT (id) ON public.api_keys TO PUBLIC;
            ALTER TABLE public.jobs OWNER TO shop_${kind}; ALTER TABLE public.branches OWNER TO shop_${kind}; ALTER TABLE public.api_keys OWNER TO shop_${kind}`);
        const theirs = async () => (await client.query(`
            SELECT c.relname, c.relacl::text, (SELECT string_agg(attacl::text, ' ') FROM pg_attribute WHERE attrelid = c.oid) AS columns
            FROM pg_class c WHERE c.relname IN ('jobs', 'branches', 'api_keys') AND c.relnamespace = 'public'::regnamespace ORDER BY 1`)).rows;
        const before = await theirs();
        expect(before.map(({ relacl }) => relacl)).not.toContain(null);

        const succeeds = async (...args: string[]) => {
            const { exitCode, output } = await tryCli(as.href, ...args);
            expect(exitCode, output).toBe(0);
            expect(output).not.toMatch(/REVOKE ALL|framework tables|are Corabase's own/i);
            expect(await theirs()).toEqual(before);
        };
        await succeeds("db", "push");
        await boot("ensure", as.href);
        expect(await theirs()).toEqual(before);
        await succeeds("db", "push");
        await boot("off", as.href);
        await succeeds("doctor", "--database");
        await succeeds("db", "generate", "init");
        const version = fs.readdirSync(path.join(base, name, "backend", "drizzle", "migrations"))[0].split("_")[0];
        await succeeds("db", "migrate", "--baseline", version);
        expect(await held()).toEqual([]);
    });

    it("closes auth's tables beside an auth table with a schema of its own, or ends with exit 1 and the SQL", async () => {
        const { client, url, cli, tryCli, boot } = await project("withheld_auth_schema");
        const members = defineAuthTable("members", { schema: "crm", columns: { id: col.uuid().primaryKey().defaultRandom() }, rls: "admin-only" });
        fs.appendFileSync(path.join(base, "withheld_auth_schema", "backend", "schema", "index.ts"), `import { defineAuthTable } from "@corabase/types";
export const members = defineAuthTable("members", { schema: "crm", columns: { id: col.uuid().primaryKey().defaultRandom() }, rls: "admin-only" });
`);
        const reaches = async () => (await client.query("SELECT has_table_privilege('cora_user', 'crm.refresh_tokens', 'SELECT') AS ok")).rows[0].ok;
        const open = "GRANT SELECT ON crm.refresh_tokens TO PUBLIC";
        await cli("db", "push");
        await client.query(open);
        await expect(boot("off", url, [notes, members])).rejects.toThrow(/crm\.refresh_tokens[\s\S]*REVOKE ALL ON crm\.refresh_tokens FROM PUBLIC;/);
        await boot("ensure", url, [notes, members]);
        expect(await reaches()).toBe(false);
        await client.query(open);
        await cli("db", "push");
        expect(await reaches()).toBe(false);
        await cli("db", "generate", "init");
        const version = fs.readdirSync(path.join(base, "withheld_auth_schema", "backend", "drizzle", "migrations"))[0].split("_")[0];
        await client.query(open);
        await cli("db", "migrate", "--baseline", version);
        expect(await reaches()).toBe(false);

        // Granted to a role the request role inherits: nobody but the operator ends that.
        await client.query("CREATE ROLE sessions_reader; GRANT SELECT ON crm.refresh_tokens TO sessions_reader; GRANT sessions_reader TO cora_user WITH INHERIT TRUE");
        for (const args of [["db", "push"], ["db", "migrate"]]) {
            const left = await tryCli(url, ...args);
            expect(left.exitCode, left.output).toBe(1);
            expect(left.output.trim().split("\n").at(-1)?.trim()).toBe("REVOKE ALL ON crm.refresh_tokens FROM sessions_reader;");
        }
        await client.query("DROP OWNED BY sessions_reader; DROP ROLE sessions_reader");
    });

    it("holds nothing after a migrate, which also closes a database left open", async () => {
        const { client, cli, boot, held } = await project("withheld_migrate");
        await cli("db", "generate", "init");
        await cli("db", "migrate");
        expect(await held()).toEqual([]);
        await boot("none");
        await client.query(OPEN_ALL);
        await cli("db", "migrate");
        expect(await held()).toEqual([]);
    });
});
