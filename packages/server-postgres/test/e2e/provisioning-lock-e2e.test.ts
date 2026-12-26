/**
 * Replicas that start together, and a replica that restarts beside a serving one.
 *
 * Requires Docker: PGlite is one session, so nothing races in it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { createCorabaseBackend } from "@corabase/server";
import { col, defineTable } from "@corabase/types";
import { createPostgresAdapter, createPostgresBootstrapper, createPostgresDatabaseConnection } from "../../src/index.js";
import { holdProvisioningLock, PROVISIONING_LOCK_KEY } from "../../src/schema/provisioning-lock.js";
import { closeAppClients, takeProvisioningLock, withAppClient } from "../../src/cli-helpers.js";
import { smallPooler } from "../helpers/small-pooler.js";
import { CliProjects, type CliProject } from "./cli-project.js";

let projects: CliProjects;
beforeAll(async () => { projects = await CliProjects.start(); }, 60_000);
afterAll(async () => { await projects?.stop(); }, 30_000);

const tables = [
    defineTable("items", { columns: { id: col.integer().primaryKey(), a: col.text().unique() }, rls: "admin-only" }),
    defineTable("notes", { columns: { id: col.integer().primaryKey(), owner: col.text() }, rls: [{ operation: "all", ownerField: "owner" }] })
];

async function boot(url: string): Promise<string> {
    const { db, pool } = createPostgresDatabaseConnection({ connectionString: url });
    try {
        const backend = await createCorabaseBackend({
            tables,
            provision: true,
            database: createPostgresAdapter({ connection: db, connectionString: url }),
            auth: { jwtSecret: "a-secret-for-this-test-only-a-secret-for-this-test" }
        });
        await backend.shutdown(500);
        return "booted";
    } catch (err) {
        return `failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
        await pool.end();
    }
}

const holders = async ({ client }: CliProject) =>
    (await client.query("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted", [PROVISIONING_LOCK_KEY])).rows;

describe("provisioning one database from several processes", () => {
    it("boots every replica that starts at the same time on a fresh database", async () => {
        const project = await projects.create("replicas");
        expect(await Promise.all(Array.from({ length: 6 }, () => boot(project.url)))).toEqual(Array(6).fill("booted"));
        // Given back: the next boot, push or migrate does not wait for this one.
        expect(await holders(project)).toEqual([]);
    }, 120_000);

    it("restarts on an unchanged database without waiting for the writes of the replica that serves it", async () => {
        const project = await projects.create("beside");
        expect(await boot(project.url)).toBe("booted");

        // A serving replica in the middle of a write, on every table there is.
        // Whatever the boot runs that conflicts with a writer waits for it, and
        // makes every later write wait behind it.
        await project.client.query("BEGIN");
        const { rows } = await project.client.query<{ name: string }>(
            "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname IN ('cora', 'public')"
        );
        for (const { name } of rows) await project.client.query(`LOCK TABLE ${name} IN ROW EXCLUSIVE MODE`);

        const waited = new Set<string>();
        const watcher = new Client({ connectionString: project.url });
        await watcher.connect();
        let watching = true;
        const watch = (async () => {
            while (watching) {
                const { rows: waiting } = await watcher.query<{ query: string }>(
                    "SELECT a.query FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND l.locktype = 'relation' AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())"
                );
                for (const { query } of waiting) waited.add(query.trim());
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        })();
        const booting = boot(project.url);
        const outcome = await Promise.race([booting, new Promise(resolve => setTimeout(() => resolve("still waiting"), 30_000))]);
        watching = false;
        await watch;
        await watcher.end();
        await project.client.query("ROLLBACK");
        await booting;
        expect([...waited]).toEqual([]);
        expect(outcome).toBe("booted");
    }, 90_000);

    it("says who it waits for, and goes on when that process dies", async () => {
        const project = await projects.create("holder");
        const said: string[] = [];
        const options = { warn: (message: string) => said.push(message), timing: { sayAfterMs: 100 } };
        const connection = { connectionString: project.url };
        await holdProvisioningLock(connection, { ...options, purpose: "db push" });
        const [{ pid }] = await holders(project);

        const second = holdProvisioningLock(connection, { ...options, purpose: "boot" });
        await expect.poll(() => said.length, { timeout: 10_000 }).toBeGreaterThan(0);
        expect(said[0]).toContain("corabase db push");
        expect(said[0]).toContain(`pg_terminate_backend(${pid})`);

        // What the server does when the process that held it is killed.
        await project.client.query("SELECT pg_terminate_backend($1)", [pid]);
        const release = await second;
        expect(await holders(project)).toHaveLength(1);
        await release?.();
        expect(await holders(project)).toEqual([]);
    }, 60_000);

    it("lets a boot in twice, whose two data sources share a database, and nobody else", async () => {
        const project = await projects.create("shared");
        const said: string[] = [];
        const options = { purpose: "boot", warn: (message: string) => said.push(message), timing: { sayAfterMs: 0, giveUpAfterMs: 1_000 } };
        const connection = { connectionString: project.url };
        const boot = {};
        const first = await holdProvisioningLock(connection, { ...options, boot });
        const second = await holdProvisioningLock(connection, { ...options, boot });
        expect(said).toEqual([]);
        await second?.();
        expect(await holders(project)).toHaveLength(1);

        await holdProvisioningLock(connection, { ...options, boot: {} });
        expect(said.at(-1)).toContain("Going on without it");
        await first?.();
        expect(await holders(project)).toEqual([]);
        // Let go by that boot, and held by another since: its own no longer.
        const other = await holdProvisioningLock(connection, options);
        said.length = 0;
        await holdProvisioningLock(connection, { ...options, boot });
        expect(said.at(-1)).toContain("Going on without it");
        await other?.();
    }, 60_000);

    it("boots two data sources on one database without waiting for itself", async () => {
        const project = await projects.create("two_sources");
        const source = (id: string) => {
            const { db, pool } = createPostgresDatabaseConnection({ connectionString: project.url });
            return { pool, bootstrapper: { ...createPostgresBootstrapper({ connection: db, connectionString: project.url }), id, isDefault: id === "(default)" } };
        };
        const sources = [source("(default)"), source("analytics")];
        const booting = createCorabaseBackend({
            tables: [...tables, defineTable("events", { database: "analytics", columns: { id: col.integer().primaryKey() }, rls: "admin-only" })],
            provision: true,
            bootstrappers: sources.map(({ bootstrapper }) => bootstrapper),
            auth: { jwtSecret: "a-secret-for-this-test-only-a-secret-for-this-test" }
        });
        const outcome = await Promise.race([
            booting.then(backend => backend.shutdown(500)).then(() => "booted"),
            new Promise(resolve => setTimeout(() => resolve("still waiting"), 30_000))
        ]);
        expect(outcome).toBe("booted");
        expect((await project.client.query("SELECT to_regclass('public.events') IS NOT NULL AS made")).rows).toEqual([{ made: true }]);
        for (const { pool } of sources) await pool.end();
    }, 60_000);

    it("names the holder to a role that may not read how long it has been there", async () => {
        const project = await projects.create("few_rights");
        await project.client.query("CREATE ROLE few_rights LOGIN PASSWORD 'x'");
        const asFewRights = new URL(project.url);
        asFewRights.username = "few_rights";
        asFewRights.password = "x";
        const said: string[] = [];
        const options = { warn: (message: string) => said.push(message), timing: { sayAfterMs: 0, giveUpAfterMs: 100 } };
        const release = await holdProvisioningLock({ connectionString: project.url }, { ...options, purpose: "db push" });
        await holdProvisioningLock({ connectionString: asFewRights.href }, { ...options, purpose: "boot" });
        await release?.();

        expect(said[0]).toMatch(/: corabase db push \(pid \d+\), backend \d+\./);
    }, 60_000);

    it("goes on without the lock rather than not at all", async () => {
        const project = await projects.create("stuck");
        const said: string[] = [];
        const options = { purpose: "boot", warn: (message: string) => said.push(message), timing: { giveUpAfterMs: 200 } };
        const release = await holdProvisioningLock({ connectionString: project.url }, options);
        await holdProvisioningLock({ connectionString: project.url }, options);
        expect(said.join("\n")).toContain("Going on without it");
        await release?.();
        await holdProvisioningLock({ connectionString: "postgres://nobody@127.0.0.1:1/none" }, options);
        expect(said.at(-1)).toContain("Could not take the lock");
    }, 60_000);

    it.each([1, 2, 3])("boots through a pooler with %i server connection(s)", async size => {
        const project = await projects.create(`pooled_${size}`);
        const pooler = await smallPooler(project.url, size);
        try {
            const outcome = await Promise.race([boot(pooler.url), new Promise(resolve => setTimeout(() => resolve("still waiting"), 30_000))]);
            expect(outcome).toBe("booted");
            expect((await project.client.query("SELECT to_regclass('public.items') IS NOT NULL AS made")).rows).toEqual([{ made: true }]);
        } finally {
            await pooler.close();
        }
    }, 60_000);

    it("does not keep the only connection a pooler has, and says so", async () => {
        const project = await projects.create("pooled_words");
        for (const [size, kept] of [[1, 0], [2, 1]]) {
            const pooler = await smallPooler(project.url, size);
            const said: string[] = [];
            const started = Date.now();
            const release = await holdProvisioningLock({ connectionString: pooler.url }, { purpose: "boot", warn: message => said.push(message), timing: { answerWithinMs: 500 } });
            expect(Date.now() - started).toBeLessThan(5_000);
            await expect.poll(() => holders(project)).toHaveLength(kept);
            expect(said.join()).toEqual(kept ? "" : expect.stringContaining("leaves no connection for the work itself"));
            await release?.();
            await pooler.close();
        }
    }, 60_000);

    it.each([[1, 0], [2, 1], [3, 1]])("runs a push's steps through a pooler with %i server connection(s), whether its lock can be kept or not", async (size, kept) => {
        const project = await projects.create(`pooled_push_${size}`);
        const pooler = await smallPooler(project.url, size);
        try {
            await takeProvisioningLock(pooler.url, "db push");
            await expect.poll(() => holders(project)).toHaveLength(kept);
            const step = withAppClient(pooler.url, async client => {
                await client.query("BEGIN; CREATE TABLE made (id int); COMMIT");
                return (await client.query("SELECT 'the step''s own answer' AS said")).rows;
            });
            expect(await step).toEqual([{ said: "the step's own answer" }]);
            await expect.poll(() => holders(project)).toHaveLength(kept);
        } finally {
            await closeAppClients();
            await pooler.close();
        }
        await expect.poll(() => holders(project)).toEqual([]);
    }, 60_000);

    it("holds a boot, a push and a migrate back until it is free", async () => {
        const project = await projects.create("held");
        const { client } = project;
        project.schema(`export const items = defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });`);
        await project.cora("db", "generate", "init");
        for (const command of ["db push", "db migrate", "boot"]) {
            const release = await holdProvisioningLock({ connectionString: project.url }, { purpose: "boot", warn: () => undefined });
            const running = command === "boot" ? boot(project.url) : project.cora(...command.split(" "));
            await expect.poll(async () => (await client.query("SELECT 1 FROM pg_stat_activity WHERE application_name LIKE $1", [`corabase ${command}%`])).rows.length, { timeout: 30_000 }).toBe(1);
            await new Promise(resolve => setTimeout(resolve, 1_500));
            expect((await client.query("SELECT to_regclass('public.items') AS items, to_regnamespace('cora') AS cora")).rows).toEqual([{ items: null, cora: null }]);
            await release?.();
            if (command === "boot") expect(await running).toBe("booted");
            else await running;
            expect((await client.query("SELECT to_regclass('public.items') IS NOT NULL AS made")).rows).toEqual([{ made: true }]);
            expect(await holders(project)).toEqual([]);
            await client.query("DROP TABLE items; DROP SCHEMA cora CASCADE");
        }
    }, 90_000);
});
