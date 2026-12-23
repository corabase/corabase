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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
import { generateAccessToken } from "../../../server/src/auth/jwt.js";
import { scopeDataDriver } from "../../../server/src/auth/rls-scope.js";
import type { HonoEnv } from "../../../server/src/api/types.js";

const SERVICE_KEY = "declared-schema-changed-e2e-service-key-0123456789abcdef";
const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;

const users = defineAuthTable("users", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), email: col.text().notNull().unique(), nickname: col.text() },
    rls: "admin-only"
});
const makers = defineTable("makers", { columns: { id: col.integer().primaryKey(), name: col.text(), early: col.text() }, rls: [...RLS] });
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
        // At once: the server does not listen yet.
        await admin.query("ALTER TABLE makers DROP COLUMN early");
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

    it("reads the tables once it listens: a change made just before was announced to nobody", async () => {
        await expect.poll(async () => (await send("GET", "/data/makers/1")).json, { timeout: 5_000 }).toEqual({ id: 1, name: "acme" });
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

/**
 * The next version's migration replaces a policy under servers of this one. Each
 * went from serving the table to refusing it, for as long as both ran.
 */
describe("a declared server while the next version's policies come in", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    let session: string;
    const app = new Hono<HonoEnv>();
    const said: string[] = [];
    const originalNodeEnv = process.env.NODE_ENV;
    const orders = defineTable("orders", {
        columns: { id: col.integer().primaryKey(), state: col.text() },
        rls: [...RLS, { operation: "select", mode: "restrictive", using: "state <> 'draft'" }]
    });
    const JWT = "declared-schema-changed-e2e-secret-long-enough-0123456789";

    /** The orders one caller reads: their ids, or the error's code. */
    const read = async () => {
        const response = await app.request("/api/data/orders", { headers: { Authorization: `Bearer ${session}` } });
        const { data, error } = await response.json();
        return error ? error.code : data.map((row: { id: number }) => row.id).sort();
    };
    const policies = async (where: string): Promise<string[]> =>
        (await admin.query(`SELECT policyname FROM pg_policies WHERE tablename = 'orders' AND ${where}`)).rows.map(row => row.policyname);
    const drop = (names: string[]) => names.map(name => `DROP POLICY "${name}" ON orders;`).join(" ");
    /** Until the server has read its tables again. */
    const reread = async (change: string) => {
        const times = () => said.filter(line => line.includes("read them again")).length;
        const before = times();
        await admin.query(`BEGIN; ${change}; COMMIT`);
        await expect.poll(times, { timeout: 5_000 }).toBeGreaterThan(before);
    };

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        for (const level of ["log", "info", "warn", "error"] as const) {
            vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
        }
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        connection = createPostgresDatabaseConnection({ connectionString: container.connectionString, poolConfig: { max: 4 }, env: {} });
        backend = await initializeCorabaseBackend({
            app, server: createServer(), tables: [orders],
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: JWT, serviceKey: SERVICE_KEY }
        });
        await admin.query("INSERT INTO orders VALUES (1, 'open'), (2, 'draft'), (3, 'old')");
        await admin.query("INSERT INTO cora.users (id, email, roles) VALUES ('ann', 'ann@example.com', '{}')");
        session = await generateAccessToken("ann", []);
    }, 180_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        await stopPgContainer(container.containerName);
    });

    it("goes on serving the table under the policies that are there, and says once which is missing", async () => {
        expect(await read()).toEqual([1, 3]);
        const [gate] = await policies("permissive = 'RESTRICTIVE'");
        await reread(`ALTER TABLE orders ADD COLUMN v2 text; ${drop([gate])}
            CREATE POLICY v2_gate ON orders AS RESTRICTIVE FOR SELECT USING (state NOT IN ('draft', 'old'))`);
        expect(await read()).toEqual([1]);
        await reread("ALTER TABLE orders ADD COLUMN v2b text");
        expect(await read()).toEqual([1]);
        expect(said.filter(line => line.includes(gate))).toEqual([expect.stringMatching(/WARN.*"orders".*still served/s)]);
    });

    it("does so when every policy is the next version's", async () => {
        await reread(`${drop(await policies("true"))} ALTER TABLE orders ADD COLUMN v2c text;
            CREATE POLICY v2_read ON orders FOR SELECT USING (state = 'old')`);
        expect(await read()).toEqual([3]);
    });

    it("refuses it while no policy stands, with its columns as they were, and serves it again once one does", async () => {
        const warnings = () => said.filter(line => /WARN.*"orders".*still served/s.test(line)).length;
        await reread("DROP POLICY v2_read ON orders");
        expect(await read()).toBe("TABLE_WITHHELD");
        const before = warnings();
        await reread("CREATE POLICY v2_read ON orders FOR SELECT USING (state = 'open')");
        expect(await read()).toEqual([1]);
        // Said again: it had stopped being true in between.
        expect(warnings()).toBe(before + 1);
    });

    it("reads them again although the notices do not stop", async () => {
        const times = () => said.filter(line => line.includes("read them again")).length;
        const before = times();
        const notices = setInterval(() => void announceSchemaChange((text, values) => admin.query(text, values), "cora db push"), 50);
        try {
            await admin.query("ALTER TABLE orders ADD COLUMN v2e text");
            await expect.poll(times, { timeout: 3_000 }).toBeGreaterThan(before);
        } finally {
            clearInterval(notices);
        }
    });

    it("refuses it where row-level security is off", async () => {
        const ann = await scopeDataDriver(backend.driver, { uid: "ann", roles: [] });
        expect(await ann.sql!("SELECT id FROM orders")).toEqual([{ id: 1 }]);
        await reread("ALTER TABLE orders DISABLE ROW LEVEL SECURITY");
        expect(await read()).toBe("TABLE_WITHHELD");
        // Nor through the caller's own SQL, which every row would answer.
        for (const query of ["SELECT id FROM orders", "SELECT o.id FROM public.\"orders\" o", "UPDATE ORDERS SET state = 'x'"]) {
            await expect(ann.sql!(query, { write: true })).rejects.toMatchObject({ status: 503, code: "TABLE_WITHHELD" });
        }
        expect(await ann.sql!("SELECT 'orders' AS said -- orders")).toEqual([{ said: "orders" }]);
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
        // Each run says it twice: with the tables in, and with their policies.
        expect(heard).toEqual([said, said, said, said]);
    }, 180_000);
});
