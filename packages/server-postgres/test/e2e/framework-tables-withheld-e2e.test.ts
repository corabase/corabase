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
import { col, defineTable } from "@corabase/types";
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
        const cli = async (...args: string[]) => {
            const result = await execa(path.join(monorepoRoot, "node_modules", ".bin", "tsx"), [path.join(pkgRoot, "src", "cli.ts"), ...args], {
                cwd: dir, reject: false, stdin: "ignore", all: true,
                env: { ...env, DATABASE_URL: url, TSX_TSCONFIG_PATH: path.join(monorepoRoot, "tsconfig.typecheck.json") }
            });
            expect(result.exitCode, result.all).toBe(0);
        };
        const boot = async (mode: "ensure" | "none" | "off") => {
            const connection = createPostgresDatabaseConnection({ connectionString: url });
            if (mode === "off") vi.stubEnv("CORABASE_PROVISION", "false");
            try {
                const backend = await initializeCorabaseBackend({
                    app: new Hono(), server: createServer(), tables: [notes],
                    database: createPostgresAdapter({ connection: connection.db, connectionString: url }),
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
        return { client, cli, boot, held, exists };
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
