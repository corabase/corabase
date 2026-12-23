/**
 * E2E: a server whose tables are declared, and a database that changes under it.
 *
 * `cora db push` (or a migration) of the next version drops a column while
 * servers of this one still run. They kept the tables read at boot, so every
 * read of the table named the dropped column and answered 500
 * DATABASE_SCHEMA_STALE until each was restarted by hand; the notification
 * they listen for was used by database-first servers only.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import pg from "pg";
import { Hono } from "hono";
import { col, defineAuthTable, defineTable, rel } from "@corabase/types";

import { CliProjects, type CliProject } from "./cli-project.js";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { announceSchemaChange } from "../../src/schema/announce-schema-change.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";

const SERVICE_KEY = "declared-schema-changed-e2e-service-key-0123456789abcdef";
const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;

const users = defineAuthTable("users", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), email: col.text().notNull().unique(), nickname: col.text() },
    rls: "admin-only"
});
const makers = defineTable("makers", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: [...RLS] });
const products = defineTable("products", {
    columns: { id: col.integer().primaryKey(), name: col.text(), price: col.integer(), stock: col.integer() },
    relations: { maker: rel.belongsTo(() => makers) },
    rls: [...RLS]
});

describe("a declared server whose database changes under it", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;

    async function send(method: string, path: string, body?: unknown, token = SERVICE_KEY) {
        const response = await app.request(`/api${path}`, {
            method,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        return { status: response.status, json: text ? JSON.parse(text) : {} };
    }
    const signIn = () => send("POST", "/auth/login", { email: "ann@example.com", password: "Correct-horse-9" });

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        connection = createPostgresDatabaseConnection({ connectionString: container.connectionString, poolConfig: { max: 4 }, env: {} });
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [users, makers, products],
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: "declared-schema-changed-e2e-secret-long-enough-0123456789", serviceKey: SERVICE_KEY, allowRegistration: true }
        });
        await admin.query("INSERT INTO makers VALUES (1, 'acme'); INSERT INTO products (id, name, price, stock, maker_id) VALUES (1, 'tea', 4, 7, 1)");
        expect((await send("POST", "/auth/register", { email: "ann@example.com", password: "Correct-horse-9" })).status).toBeLessThan(300);
    }, 180_000);

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        await stopPgContainer(container.containerName);
    });

    it("serves the rows without a column that was dropped, and goes on writing and signing in", async () => {
        expect((await send("GET", "/data/products/1")).json).toEqual({ id: 1, name: "tea", price: 4, stock: 7, makerId: 1 });
        await admin.query("ALTER TABLE products DROP COLUMN price; ALTER TABLE users DROP COLUMN nickname");

        await expect.poll(async () => (await send("GET", "/data/products/1")).json, { timeout: 5_000 })
            .toEqual({ id: 1, name: "tea", stock: 7, makerId: 1 });
        expect((await send("GET", "/data/products?include=maker")).json.data).toEqual([
            { id: 1, name: "tea", stock: 7, makerId: 1, maker: { id: 1, name: "acme" } }
        ]);
        expect((await send("POST", "/data/products", { id: 2, name: "coffee" })).json).toEqual({ id: 2, name: "coffee", stock: null, makerId: null });
        expect((await send("PATCH", "/data/products/2", { price: 3 })).status).toBe(400);
        expect((await signIn()).status).toBe(200);
        expect((await send("GET", "/data/users")).status).toBe(200);
    });

    it("does so where no event trigger can tell it, told by what a push says when it is done", async () => {
        await admin.query("DROP EVENT TRIGGER cora_schema_change_ddl");
        await admin.query("ALTER TABLE products DROP COLUMN stock");
        expect((await send("GET", "/data/products/1")).status).toBe(500);
        await announceSchemaChange((text, values) => admin.query(text, values), "cora db push");
        await expect.poll(async () => (await send("GET", "/data/products/1")).json, { timeout: 5_000 })
            .toEqual({ id: 1, name: "tea", makerId: 1 });
    });

    it("drops the relation with its foreign key", async () => {
        await admin.query("ALTER TABLE products DROP COLUMN maker_id");
        await announceSchemaChange((text, values) => admin.query(text, values), "cora db push");
        await expect.poll(async () => (await send("GET", "/data/products/1")).json, { timeout: 5_000 }).toEqual({ id: 1, name: "tea" });
        expect((await send("GET", "/data/makers/1")).json).toEqual({ id: 1, name: "acme" });
    });
});

describe("a push or a migration, on a database with no event trigger", () => {
    let projects: CliProjects;
    beforeAll(async () => { projects = await CliProjects.start(); }, 90_000);
    afterAll(async () => { await projects?.stop(); });

    const itemsWith = (column: string) =>
        `export const items = defineTable("items", { columns: { id: col.integer().primaryKey(), ${column} }, rls: "admin-only" });`;

    it.each([
        ["db push", async (project: CliProject) => { await project.cora("db", "push", "--allow-destructive"); }],
        ["db migrate", async (project: CliProject, step: string) => {
            await project.cora("db", "generate", step);
            await project.cora("db", "migrate");
        }]
    ])("tells the servers that listen: %s", async (command, apply) => {
        const project = await projects.create(command.replace(" ", "_"));
        const heard: string[] = [];
        project.client.on("notification", ({ channel, payload }) => heard.push(`${channel} ${JSON.parse(payload ?? "{}").tag}`));
        await project.client.query("LISTEN cora_schema_changed");

        project.schema(itemsWith("a: col.text(), b: col.text()"));
        await apply(project, "first");
        project.schema(itemsWith("a: col.text()"));
        await apply(project, "second");
        await project.client.query("SELECT 1");
        const said = `cora_schema_changed cora ${command}`;
        expect(heard).toEqual([said, said]);
    }, 180_000);
});
