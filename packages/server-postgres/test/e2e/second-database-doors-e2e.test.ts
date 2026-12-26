/**
 * E2E: every door reaches a table that lives in a second database.
 *
 * The per-table REST routes know their table from the URL and always did. The
 * doors that learn it later — a batch and an MCP call from the body, a function
 * from its own call, a socket from the frame — were handed the default
 * database's driver, which has no such table: a 500, an "internal error", a
 * "Table not found" for a table that is served.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { WebSocket as NodeWebSocket } from "ws";
import { Hono } from "hono";
import { col, database, defineTable } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresBootstrapper } from "../../src/PostgresBootstrapper.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import { generateAccessToken, generateMcpAccessToken } from "../../../server/src/auth/jwt.js";
import { getDriver } from "../../../server/src/functions/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";

const SERVICE_KEY = "second-database-doors-e2e-service-key-0123456789abcdef";
const ORIGIN = "http://localhost";

/** Each caller reads and writes the rows of their own: a door that forgot who asks shows the others'. */
const OWN = [{ operations: ["select", "insert", "update", "delete"], using: "owner = cora.uid()", withCheck: "owner = cora.uid()" }] as const;
const columns = { id: col.integer().primaryKey(), title: col.text(), owner: col.text() };

describe("the doors of a table in a second database", () => {
    let container: PgContainer;
    let main: pg.Client;
    let analytics: pg.Client;
    let connections: ReturnType<typeof createPostgresDatabaseConnection>[] = [];
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    let server: Server;
    let session: string;
    let grant: string;
    const app = new Hono<HonoEnv>();
    const said: string[] = [];
    const before = { env: process.env.NODE_ENV, url: process.env.CORABASE_PUBLIC_URL };

    async function send(method: string, path: string, body?: unknown, token = session) {
        const response = await app.request(path, {
            method,
            headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        return { status: response.status, json: text ? JSON.parse(text) : {} };
    }
    const batch = (operations: unknown[]) => send("POST", "/api/data/_batch", { operations });
    const mcp = async (name: string, args: object) => {
        const { json } = await send("POST", `${ORIGIN}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, grant);
        return { failed: json.result?.isError === true || json.error !== undefined, said: JSON.stringify(json) };
    };
    const socket = (type: string, payload: unknown) => new Promise<{ type: string; payload: any }>((resolve, reject) => {
        const ws = new NodeWebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
        ws.on("error", reject);
        ws.on("open", () => ws.send(JSON.stringify({ type: "AUTHENTICATE", requestId: "auth", payload: { token: session } })));
        ws.on("message", (raw) => {
            const frame = JSON.parse(String(raw));
            if (frame.requestId === "auth") ws.send(JSON.stringify({ type, requestId: "ask", payload }));
            if (frame.requestId === "ask") { ws.close(); resolve(frame); }
        });
    });

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        process.env.CORABASE_PUBLIC_URL = ORIGIN;
        container = await startPgContainer();
        main = new pg.Client({ connectionString: container.connectionString });
        await main.connect();
        await main.query("CREATE DATABASE analytics");
        const analyticsUrl = container.connectionString.replace("/rebase?", "/analytics?");
        analytics = new pg.Client({ connectionString: analyticsUrl });
        await analytics.connect();
        connections = [container.connectionString, analyticsUrl].map(connectionString =>
            createPostgresDatabaseConnection({ connectionString, poolConfig: { max: 4 }, env: {} }));

        const posts = defineTable("posts", { columns, history: true, rls: [...OWN] });
        const events = defineTable("events", { database: database("analytics"), columns, history: true, rls: [...OWN] });
        const functions = new Hono<HonoEnv>();
        functions.get("/", async c => {
            const driver = getDriver(c)!;
            await driver.save({ path: "events", values: { id: 20, title: "from a function", owner: "ann" }, status: "new" });
            return c.json({
                events: await driver.fetchCollection({ path: "events", orderBy: "id", order: "asc" }),
                posts: await driver.count!({ path: "posts" }),
                other: await driver.sql!("SELECT current_database() AS name"),
                namesake: await driver.sql!("SELECT * FROM events"),
                together: await driver.readTogether!(reader => Promise.all([
                    reader.fetchCollection({ path: "events", orderBy: "id", order: "asc" }), reader.count!({ path: "events" }), reader.count!({ path: "posts" })
                ]))
            });
        });
        for (const level of ["log", "info", "warn"] as const) {
            vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
        }
        server = createServer();
        backend = await initializeCorabaseBackend({
            app,
            server,
            tables: [posts, events],
            bootstrappers: [
                { ...createPostgresBootstrapper({ connection: connections[0].db, connectionString: container.connectionString }), id: "(default)", isDefault: true },
                { ...createPostgresBootstrapper({ connection: connections[1].db, connectionString: analyticsUrl }), id: "analytics", isDefault: false }
            ],
            auth: { jwtSecret: "second-database-doors-e2e-secret-long-enough-0123456789", serviceKey: SERVICE_KEY },
            history: true,
            rateLimit: { enabled: false },
            functions: { mine: functions },
            surfaces: { mcp: true }
        });
        await new Promise<void>(resolve => server.listen(0, resolve));
        await main.query("INSERT INTO cora.users (id, email, email_verified, roles) VALUES ('ann', 'ann@example.com', true, '{}')");
        session = await generateAccessToken("ann", []);
        grant = await generateMcpAccessToken({
            uid: "ann", roles: [], scope: "data:read data:write data:delete", clientId: "e2e", aud: `${ORIGIN}/mcp`, iss: ORIGIN
        }, 3600);
        await main.query("CREATE TABLE public.events AS SELECT 1 AS id, 'left here' AS note; GRANT SELECT ON public.events TO cora_user");
        await analytics.query("INSERT INTO events VALUES (1, 'one', 'ann'), (2, 'hidden', 'bob')");
    }, 180_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        await backend?.shutdown(1_000).catch(() => {});
        server?.close();
        _resetCorabaseMock();
        process.env.NODE_ENV = before.env;
        if (before.url === undefined) delete process.env.CORABASE_PUBLIC_URL;
        else process.env.CORABASE_PUBLIC_URL = before.url;
        for (const connection of connections) await connection.pool.end().catch(() => {});
        await main?.end().catch(() => {});
        await analytics?.end().catch(() => {});
        await stopPgContainer(container.containerName);
    });

    it("writes a batch that is all on it, as the caller", async () => {
        const written = await batch([
            { op: "create", table: "events", ref: "new", values: { id: 3, title: "three", owner: "ann" } },
            { op: "update", table: "events", id: { $ref: "new.id" }, values: { title: "tres" } }
        ]);
        expect(written).toMatchObject({ status: 200, json: { data: [{ id: 3 }, { id: 3, title: "tres" }] } });
        expect((await batch([{ op: "update", table: "events", id: 2, values: { title: "mine now" } }])).status).toBe(404);
        expect((await batch([{ op: "create", table: "events", values: { id: 4, title: "x", owner: "bob" } }])).status).toBe(403);
        expect((await batch([{ op: "create", table: "posts", values: { id: 1, title: "post", owner: "ann" } }])).status).toBe(200);
    });

    it("refuses a batch over two databases, with nothing written", async () => {
        const refused = await batch([
            { op: "create", table: "posts", values: { id: 9, title: "p", owner: "ann" } },
            { op: "create", table: "events", values: { id: 9, title: "e", owner: "ann" } }
        ]);
        expect(refused).toMatchObject({ status: 400, json: { error: { code: "BATCH_UNSUPPORTED" } } });
        for (const [client, table] of [[main, "posts"], [analytics, "events"]] as const) {
            expect((await client.query(`SELECT 1 FROM ${table} WHERE id = 9`)).rowCount).toBe(0);
        }
    });

    it("answers the MCP tools", async () => {
        for (const [tool, args] of [
            ["query_table", { table: "events" }], ["count_rows", { table: "events" }], ["get_row", { table: "events", id: "1" }],
            ["aggregate_rows", { table: "events", select: ["count()"] }],
            ["create_row", { table: "events", data: { id: 10, title: "ten", owner: "ann" } }],
            ["update_row", { table: "events", id: "10", data: { title: "diez" } }], ["query_table", { table: "posts" }]
        ] as const) {
            const answer = await mcp(tool, args);
            expect([tool, answer.failed ? answer.said : "answered"]).toEqual([tool, "answered"]);
            expect(answer.said).not.toContain("hidden");
        }
        expect((await analytics.query("SELECT title FROM events WHERE id = 10")).rows).toEqual([{ title: "diez" }]);
    });

    it("gives a function a driver that reaches both, as the caller", async () => {
        const { status, json } = await send("GET", "/api/functions/mine");
        expect(status).toBe(200);
        expect(json.events.map((row: { id: number }) => row.id)).toEqual(expect.arrayContaining([1, 20]));
        expect(JSON.stringify(json)).not.toContain("hidden");
        expect(json).toMatchObject({ posts: expect.any(Number), other: [{ name: "rebase" }] });
        // Its SQL runs on the default database, whose own `events` no table file declares.
        expect(json.namesake).toEqual([{ id: 1, note: "left here" }]);
        // Reads run together are the caller's too, wherever each table is.
        expect(json.together).toEqual([json.events, json.events.length, json.posts]);
    });

    it("answers a socket's one-shot reads and writes", async () => {
        const rows = await socket("FETCH_COLLECTION", { path: "events" });
        expect(JSON.stringify(rows)).toContain("\"one\"");
        expect(JSON.stringify(rows)).not.toContain("hidden");
        expect(JSON.stringify(await socket("FETCH_ONE", { path: "events", id: 1 }))).toContain("\"one\"");
        expect((await socket("SAVE", { path: "events", values: { id: 30, title: "socket", owner: "ann" }, status: "new" })).type).not.toBe("ERROR");
        expect((await socket("DELETE", { row: { path: "events", id: 30 } })).type).not.toBe("ERROR");
        expect(await socket("FETCH_COLLECTION", { path: "ghosts" })).toMatchObject({ payload: { error: { code: "TABLE_NOT_FOUND" } } });
    });

    it("says that it keeps no history, at boot and on the route", async () => {
        const lines = said.filter(line => line.includes("history: true"));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/"events".*"analytics".*not recorded/);
        expect(await send("GET", "/api/data/events/1/history")).toMatchObject({
            status: 400, json: { error: { message: "History is not enabled for table 'events'" } }
        });
        await send("POST", "/api/data/posts", { id: 5, title: "kept", owner: "ann" });
        expect((await send("GET", "/api/data/posts/5/history")).json.data).toHaveLength(1);
    });
});
