/**
 * A `cora db push` that fails part-way must not leave a table open.
 *
 * Push runs Atlas first — which commits the new tables — and then a row of
 * steps that can each refuse: the vector DDL, the search DDL, the triggers, the
 * policies. `cora_user`, the role every authenticated request runs as, holds
 * SELECT/INSERT/UPDATE/DELETE on a new table the moment it is created (the
 * schema's default privileges), and `schema.sql` cannot carry `ENABLE ROW LEVEL
 * SECURITY` because Atlas's free tier neither plans nor reads it. Left to the
 * policies step, it would come last, and a refusal before it would leave a new
 * `secrets` table open to every caller. So the plan's own transaction switches
 * it on for the tables it creates, and the push then for every declared table,
 * before any step that can refuse.
 *
 * Such a step no longer keeps the policies out, so the push here loses both: a
 * file in `backend/sql/` defines the function a rule calls, and fails. The
 * tables are committed, the file is not, and neither is any policy. The file
 * fails with the tables whose row-level security is off at that moment, so the
 * order is seen too.
 *
 * Requires Docker.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import pg from "pg";
import { fileURLToPath } from "url";
import { execa } from "execa";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "../..");
const monorepoRoot = path.resolve(pkgRoot, "../..");

/** Defines what the rule of `secrets` calls — after it has said which tables are open, and failed. */
const HELPER_SQL = `CREATE FUNCTION public.may_read_secrets() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
DO $$ BEGIN
    RAISE EXCEPTION 'tables without row-level security: [%]', (
        SELECT coalesce(string_agg(relname, ', ' ORDER BY relname), '') FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity);
END $$;
`;

/** A table whose rule calls a function of the project's — and a junction to `tags`. */
const SECRETS_TS = `import { col, defineTable, rel } from "@corabase/types";
import { tags } from "./tags";

export const secrets = defineTable("secrets", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        value: col.text()
    },
    relations: {
        tags: rel.manyToMany(() => tags)
    },
    rls: [
        { operation: "select", using: "public.may_read_secrets()" }
    ]
});
`;

const TAGS_TS = `import { col, defineTable } from "@corabase/types";

export const tags = defineTable("tags", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        label: col.text()
    },
    rls: "admin-only"
});
`;

function cleanEnv(connectionString: string): Record<string, string> {
    const env = { ...process.env } as Record<string, string>;
    for (const key of Object.keys(env)) {
        if (/^(npm_|PNPM_|pnpm_|NPM_)/i.test(key)) delete env[key];
    }
    env.DATABASE_URL = connectionString;
    // The schema modules import `@corabase/types` from outside the workspace;
    // the typecheck config maps every `@corabase/*` onto source.
    env.TSX_TSCONFIG_PATH = path.join(monorepoRoot, "tsconfig.typecheck.json");
    return env;
}

describe("db push that fails after Atlas leaves every managed table RLS-on", () => {
    let container: PgContainer;
    let dbClient: pg.Client;
    let workDir: string;
    let schemaDir: string;
    let env: Record<string, string>;
    const cliScript = path.join(pkgRoot, "src", "cli.ts");

    beforeAll(async () => {
        container = await startPgContainer();
        dbClient = new pg.Client({ connectionString: container.connectionString });
        await dbClient.connect();

        const base = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-push-rls-"));
        workDir = path.join(base, "backend");
        schemaDir = path.join(workDir, "schema");
        fs.mkdirSync(schemaDir, { recursive: true });
        fs.writeFileSync(path.join(workDir, "package.json"),
            JSON.stringify({ name: "e2e-push-rls-backend", type: "module" }));
        env = cleanEnv(container.connectionString);
    }, 60_000);

    afterAll(async () => {
        if (dbClient) try { await dbClient.end(); } catch { /* ignore */ }
        if (container) await stopPgContainer(container.containerName);
    }, 30_000);

    function runPush() {
        const tsxBin = path.join(monorepoRoot, "node_modules", ".bin", "tsx");
        return execa(
            tsxBin,
            [cliScript, "db", "push", "--schema-dir", schemaDir],
            { cwd: workDir, env, reject: false, stdin: "ignore", all: true }
        );
    }

    /** `relrowsecurity` for every ordinary table in `public`. */
    async function rlsByTable(): Promise<Record<string, boolean>> {
        const res = await dbClient.query<{ relname: string; relrowsecurity: boolean }>(
            `SELECT c.relname, c.relrowsecurity FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`
        );
        return Object.fromEntries(res.rows.map(r => [r.relname, r.relrowsecurity]));
    }

    it("locks the tables Atlas created when neither the project's SQL nor the policies can follow", async () => {
        // ── 1. A clean push, which leaves `cora_user` its default privileges ──
        fs.writeFileSync(path.join(schemaDir, "tags.ts"), TAGS_TS);
        fs.writeFileSync(path.join(schemaDir, "index.ts"), `export { tags } from "./tags";\n`);
        const first = await runPush();
        expect(first.exitCode, first.all).toBe(0);

        // ── 2. New tables, one that lost its lock, and a file that fails
        //       before their policies ──────────────────────────────────────
        await dbClient.query("ALTER TABLE tags DISABLE ROW LEVEL SECURITY");
        fs.writeFileSync(path.join(schemaDir, "secrets.ts"), SECRETS_TS);
        fs.writeFileSync(path.join(schemaDir, "index.ts"),
            `export { secrets } from "./secrets";\nexport { tags } from "./tags";\n`);
        fs.mkdirSync(path.join(workDir, "sql"), { recursive: true });
        fs.writeFileSync(path.join(workDir, "sql", "010_helper.sql"), HELPER_SQL);
        const failed = await runPush();
        const output = failed.all ?? "";

        // It failed where the scenario says it does: after Atlas, in the file
        // and then in the policies.
        expect(failed.exitCode, output).not.toBe(0);
        expect(output).toContain("tables without row-level security: []");
        const policies = await dbClient.query("SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename <> 'tags'");
        expect(policies.rows, output).toEqual([]);

        const rls = await rlsByTable();
        // Atlas did create them, the junction included — this is the state the failure leaves behind.
        expect(Object.keys(rls)).toHaveLength(3);
        expect(Object.keys(rls)).toEqual(expect.arrayContaining(["secrets", "tags"]));
        expect(rls).toEqual(Object.fromEntries(Object.keys(rls).map(t => [t, true])));

        // And what that means to the role every authenticated request runs as:
        // a row the owner wrote is not reachable — RLS with no policy denies.
        await dbClient.query(`INSERT INTO secrets (value) VALUES ('the launch codes')`);
        const { rows: [{ granted }] } = await dbClient.query("SELECT has_table_privilege('cora_user', 'secrets', 'SELECT') AS granted");
        expect(granted).toBe(true);
        await dbClient.query("BEGIN");
        try {
            await dbClient.query("SET LOCAL ROLE cora_user");
            const seen = await dbClient.query(`SELECT value FROM secrets`);
            expect(seen.rows).toEqual([]);
        } finally {
            await dbClient.query("ROLLBACK");
        }
    }, 240_000);
});
