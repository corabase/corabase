/**
 * E2E: the commands read a database set to another `DateStyle` as its server
 * does.
 *
 * A policy, a default and an index predicate come back from Postgres in the
 * session's spelling, dates included. The server's connections set theirs
 * (`VALUE_FORMATS`); a command that read the same policy as `'03.02.2026'`
 * stamped it in a way no boot agreed with, and one that read a branch's
 * creation time had no date at all.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import path from "path";
import { fileURLToPath } from "url";
import { execa } from "execa";
import pg from "pg";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { closeAppClients, withAppClient } from "../../src/cli-helpers.js";
import { createPostgresBootstrapper, createPostgresDatabaseConnection } from "../../src/index.js";
import { runPolicyChecks } from "../../src/schema/doctor-policy-checks.js";
import { ensureTablePolicies } from "../../src/schema/ensure-policies.js";
import { stampPoliciesStoredAsRendered } from "../../src/schema/migrate-policy-stamps.js";
import { readKeptDefaults } from "../../src/schema/push-kept-defaults.js";
import { readSupabaseCatalogue } from "../../src/schema/supabase/catalogue.js";

const DAYS = compileSchema([defineTable("days", {
    columns: { id: col.integer().primaryKey(), day: col.date() },
    rls: [{ operation: "select", using: "{day} >= '2026-02-03'" }]
})]);
vi.mock("../../src/schema/load-tables.js", () => ({ loadTables: async () => DAYS }));

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const monorepoRoot = path.resolve(pkgRoot, "../..");

describe("a command on a database with DateStyle German", () => {
    let container: PgContainer;
    let url: string;
    let owner: pg.Client;

    beforeAll(async () => {
        container = await startPgContainer();
        url = container.connectionString;
        owner = new pg.Client({ connectionString: url });
        await owner.connect();
        await owner.query("ALTER DATABASE rebase SET DateStyle = 'German, DMY'");
        await owner.end();
        owner = new pg.Client({ connectionString: url });
        await owner.connect();
        await owner.query("CREATE TABLE days (id integer PRIMARY KEY, day date DEFAULT '2026-02-03')");
        const conn = createPostgresDatabaseConnection({ connectionString: url });
        try {
            const bootstrapper = createPostgresBootstrapper({ connectionString: url, connection: conn.db });
            await bootstrapper.ensureRlsRuntime!(await bootstrapper.initializeDriver({ tables: DAYS, realtime: { subscribe: false, provision: false } }));
        } finally {
            await conn.pool.end();
        }
    }, 180_000);

    afterAll(async () => {
        await closeAppClients();
        await owner?.end();
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    const boot = async () => {
        const { pool } = createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: 1 }, env: {} });
        try {
            return await ensureTablePolicies(pool, DAYS, undefined, { adminRoleAvailable: false });
        } finally {
            await pool.end();
        }
    };

    it("stamps a policy that names a date as the boot reads it", async () => {
        expect(await boot()).toMatchObject({ failures: [], unchanged: 0 });
        expect(await withAppClient(url, (client) => stampPoliciesStoredAsRendered(client, DAYS, { searchPath: "public", adminRoleAvailable: false }))).toEqual({ stamped: 0 });
        expect(await boot()).toMatchObject({ policiesApplied: 0, unchanged: 1 });
    });

    it("compares that policy without having to try its rule", async () => {
        await boot();
        // Trying a rule takes the table's owner, which this login is not.
        await owner.query("CREATE ROLE reader LOGIN PASSWORD 'reader'");
        const reader = new URL(url);
        reader.username = "reader";
        reader.password = "reader";
        const said: string[] = [];
        const spies = (["log", "error", "warn"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => { said.push(args.join(" ")); }));
        try {
            await runPolicyChecks("./schema", reader.toString());
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
        expect(said.join("\n")).toContain("RLS policies match your tables (1 table(s) checked)");
    });

    it("keeps a default's day, wherever the statement that keeps it is read", async () => {
        const kept = await withAppClient(url, (client) => readKeptDefaults(client, [{ schema: "public", table: "days", column: "day" }]));
        expect(kept).toMatchObject([{ expression: "'2026-02-03'::date" }]);
    });

    it("reads a default to migrate the same way, and leaves the session as it was", async () => {
        await owner.query("CREATE ROLE anon");
        await owner.query("CREATE ROLE authenticated");
        await owner.query("BEGIN READ ONLY");
        try {
            const { schemas } = await readSupabaseCatalogue(owner);
            const columns = schemas.flatMap((schema) => schema.columns).filter((column) => column.table_name === "days" && column.column_name === "day");
            expect(columns).toMatchObject([{ column_default: "'2026-02-03'::date" }]);
        } finally {
            await owner.query("ROLLBACK");
        }
        expect((await owner.query("SHOW DateStyle")).rows).toEqual([{ DateStyle: "German, DMY" }]);
    });

    it("says when a branch was created", async () => {
        const branch = (...args: string[]) => execa(path.join(monorepoRoot, "node_modules", ".bin", "tsx"), [path.join(pkgRoot, "src", "cli.ts"), "db", "branch", ...args], {
            cwd: pkgRoot,
            env: { DATABASE_URL: url, TSX_TSCONFIG_PATH: path.join(monorepoRoot, "tsconfig.typecheck.json") },
            reject: false,
            stdin: "ignore",
            all: true
        });
        await owner.end();
        await closeAppClients();
        const created = await branch("create", "feature");
        expect(created.exitCode, created.all).toBe(0);
        const info = await branch("info", "feature");
        expect(info.exitCode, info.all).toBe(0);
        expect(info.all).toMatch(new RegExp(`Created: +${new Date().toISOString().slice(0, 8)}`));
    }, 90_000);
});
