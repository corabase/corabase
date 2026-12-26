/**
 * What a server before PostgreSQL 15 gets: everything but a plain `defineView`,
 * which is refused before a statement runs, by a push, its dry run and a boot.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { ensureTables } from "../../src/schema/ensure-tables.js";
import { loadTables } from "../../src/schema/load-tables.js";
import path from "node:path";
import { CliProjects } from "./cli-project.js";

let projects: CliProjects;
beforeAll(async () => { projects = await CliProjects.start({ image: "postgres:14-alpine" }); }, 120_000);
afterAll(async () => { await projects?.stop(); }, 30_000);

const schema = (view: string) => `export const items = defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
export const seen = defineView("seen", { columns: { id: col.integer().primaryKey() }, query: "SELECT id FROM items"${view} });`;

it("refuses a view that runs as its caller before anything is applied, and takes a materialized one", async () => {
    const project = await projects.create("views_before_15");
    const tables = async () => (await project.client.query("SELECT 1 FROM pg_class WHERE relname IN ('items', 'seen')")).rows.length;
    project.schema(schema(""));
    for (const args of [["db", "push", "--dry-run"], ["db", "push"]]) {
        const { exitCode, output } = await project.tryCora(...args);
        expect(exitCode, output).toBe(1);
        expect(output).toMatch(/needs PostgreSQL 15 or later[\s\S]*materialized: true[\s\S]*public\.seen/);
        expect(await tables()).toBe(0);
    }
    const declared = await loadTables(path.join(project.dir, "schema"));
    await expect(ensureTables(project.client, declared)).rejects.toThrow("needs PostgreSQL 15 or later");
    expect(await tables()).toBe(0);

    project.schema(schema(", materialized: true"));
    await project.cora("db", "push");
    expect(await tables()).toBe(2);
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
}, 120_000);

it("applies a migration and its policies", async () => {
    const project = await projects.create("migrate_before_16");
    project.schema(`export const items = defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });`);
    await project.cora("db", "generate", "init");
    await project.cora("db", "migrate");
}, 120_000);
