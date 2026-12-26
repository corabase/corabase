/**
 * E2E: a column its table withholds leaves by no other door.
 *
 * `/api/data` takes a `.private()` or `.access({ read })` column off every row
 * it serves. The auth answers build their user from the same table by another
 * way, and change capture, webhooks, the job queue and the replay log are told
 * of a row outside any request. Each is asked here for four columns: private,
 * readable by one role, readable by nobody, and one the database alone has.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { WebSocket as NodeWebSocket } from "ws";
import { Hono } from "hono";
import { col, defineAuthTable, defineTable } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { UserData } from "../../../server/src/auth/interfaces.js";
import type { HonoEnv } from "../../../server/src/api/types.js";

const SERVICE_KEY = "withheld-columns-e2e-service-key-0123456789abcdef";
const PASSWORD = "Correct-horse-9";
const withheld = {
    creditScore: col.text().private(),
    salaryBand: col.text().access({ read: ["hr"] }),
    vetted: col.text().access({ read: [] })
};
const VALUES = "credit_score = 'is-private', salary_band = 'is-for-hr', vetted = 'is-for-nobody', added_by_hand = 'is-undeclared'";
const WITHHELD = /is-private|is-for-hr|is-for-nobody|is-undeclared|credit_?score|salary_?band|vetted|added_?by_?hand/i;

const users = defineAuthTable("users", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), email: col.text().notNull().unique(), roles: col.text().array(), nickname: col.text(), ...withheld },
    rls: [{ operation: "select", access: "public" }]
});
const deals = defineTable("deals", {
    columns: { id: col.integer().primaryKey(), title: col.text(), ...withheld },
    history: true,
    rls: [{ operations: ["select", "insert", "update", "delete"], access: "public" }]
});

describe.each(["trigger", "wal"])("a withheld column, with change capture by %s", (capture) => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    let server: Server;
    const app = new Hono<HonoEnv>();
    const created: UserData[] = [];
    const before = { env: process.env.NODE_ENV, direct: process.env.DATABASE_DIRECT_URL, cdc: process.env.REALTIME_CDC };

    async function send(method: string, path: string, body?: unknown, token?: string) {
        const response = await app.request(`/api${path}`, {
            method,
            headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        return { status: response.status, text, json: text ? JSON.parse(text) : {} };
    }
    const signIn = async (email: string) => (await send("POST", "/auth/login", { email, password: PASSWORD })).json;

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        for (const level of ["log", "info", "warn", "debug"] as const) vi.spyOn(console, level).mockImplementation(() => {});
        container = await startPgContainer({ args: ["-c", "wal_level=logical"] });
        process.env.DATABASE_DIRECT_URL = container.connectionString;
        process.env.REALTIME_CDC = capture;
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        connection = createPostgresDatabaseConnection({ connectionString: container.connectionString, poolConfig: { max: 6 }, env: {} });
        server = createServer();
        backend = await initializeCorabaseBackend({
            app,
            server,
            tables: [users, deals],
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: {
                jwtSecret: "withheld-columns-e2e-secret-long-enough-0123456789", serviceKey: SERVICE_KEY, allowRegistration: true,
                hooks: { afterUserCreate: async user => { created.push(user); } }
            },
            history: true,
            jobs: { enabled: true },
            rateLimit: { enabled: false }
        });
        await new Promise<void>(resolve => server.listen(0, resolve));
        await admin.query("ALTER TABLE users ADD COLUMN added_by_hand text; ALTER TABLE deals ADD COLUMN added_by_hand text");
        // The server hears of it and reads its tables again.
        await new Promise(resolve => setTimeout(resolve, 1_500));
        for (const email of ["ann@example.com", "bob@example.com"]) {
            expect((await send("POST", "/auth/register", { email, password: PASSWORD })).status).toBe(201);
        }
        await admin.query(`UPDATE users SET ${VALUES}, nickname = 'is-shown'`);
        await admin.query("UPDATE users SET roles = '{admin}' WHERE email = 'ann@example.com'");
        await admin.query("UPDATE users SET roles = '{}' WHERE email = 'bob@example.com'");
        await admin.query(`INSERT INTO deals (id, title) VALUES (1, 'one'); UPDATE deals SET ${VALUES}`);
    }, 180_000);

    afterAll(async () => {
        vi.restoreAllMocks();
        await backend?.shutdown(1_000).catch(() => {});
        server?.close();
        _resetCorabaseMock();
        for (const [key, value] of [["NODE_ENV", before.env], ["DATABASE_DIRECT_URL", before.direct], ["REALTIME_CDC", before.cdc]] as const) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        await stopPgContainer(container.containerName);
    });

    it("is in no answer of the auth routes, nor in a token", async () => {
        const bob = await signIn("bob@example.com");
        const { accessToken, refreshToken } = bob.tokens;
        const answers: Record<string, string> = {
            signIn: JSON.stringify(bob),
            claims: Buffer.from(accessToken.split(".")[1], "base64url").toString(),
            me: (await send("GET", "/auth/me", undefined, accessToken)).text,
            patchMe: (await send("PATCH", "/auth/me", { displayName: "Bob" }, accessToken)).text,
            refresh: (await send("POST", "/auth/refresh", { refreshToken })).text
        };
        const ann = (await signIn("ann@example.com")).tokens.accessToken;
        answers.admin = JSON.stringify(await signIn("ann@example.com"));
        answers.list = (await send("GET", "/admin/users", undefined, ann)).text;
        answers.one = (await send("GET", `/admin/users/${bob.user.uid}`, undefined, ann)).text;
        answers.changed = (await send("PUT", `/admin/users/${bob.user.uid}`, { displayName: "Robert" }, ann)).text;
        // An admin reads what only a role may; nobody reads the rest.
        const forAdmins = /salaryband|is-for-hr/g;
        for (const [door, text] of Object.entries(answers)) {
            expect(text.length, door).toBeGreaterThan(20);
            expect(door === "admin" ? text.replace(forAdmins, "") : text, door).not.toMatch(WITHHELD);
        }
        // What it does not withhold is still there, a role's own column with it.
        expect(JSON.parse(answers.me).user.metadata).toEqual({ nickname: "is-shown" });
        expect(JSON.parse(answers.signIn).user.metadata).toEqual({ nickname: "is-shown" });
        expect(JSON.parse(answers.admin).user.metadata).toEqual({ nickname: "is-shown", salaryband: "is-for-hr" });
        await admin.query("UPDATE users SET roles = '{hr}' WHERE email = 'bob@example.com'");
        expect((await signIn("bob@example.com")).user.metadata).toEqual({ nickname: "is-shown", salaryband: "is-for-hr" });
        await admin.query("UPDATE users SET roles = '{}' WHERE email = 'bob@example.com'");
    });

    it("is not lost to the server's own code, nor by an update of the profile", async () => {
        expect(Object.keys(created[0].metadata ?? {})).toEqual(expect.arrayContaining(["creditscore", "salaryband", "vetted"]));
        const { rows } = await admin.query("SELECT credit_score, salary_band, vetted, added_by_hand FROM users WHERE email = 'bob@example.com'");
        expect(rows).toEqual([{ credit_score: "is-private", salary_band: "is-for-hr", vetted: "is-for-nobody", added_by_hand: "is-undeclared" }]);
    });

    // `users` does not declare `disabledAt`, which `/api/data/users` then leaves out.
    it("still tells an administrator that an account is switched off", async () => {
        const ann = (await signIn("ann@example.com")).tokens.accessToken;
        const { rows: [{ id }] } = await admin.query("SELECT id FROM users WHERE email = 'bob@example.com'");
        expect((await send("PUT", `/admin/users/${id}`, { disabled: true }, ann)).json.user.disabled).toBe(true);
        expect((await send("GET", `/admin/users/${id}`, undefined, ann)).json.user.disabled).toBe(true);
        const { users: listed } = (await send("GET", "/admin/users", undefined, ann)).json;
        expect(listed.find((each: { uid: string }) => each.uid === id).disabled).toBe(true);
        // Studio's table editor reads the stored rows.
        const stored = (await send("GET", "/admin/db/tables/users/rows?schema=public", undefined, ann)).json.rows;
        expect(stored.find((each: { id: string }) => each.id === id).disabled_at).toEqual(expect.any(String));
        expect((await send("POST", "/auth/login", { email: "bob@example.com", password: PASSWORD })).status).toBe(403);
        expect((await send("PUT", `/admin/users/${id}`, { disabled: false }, ann)).json.user.disabled).toBe(false);
        expect((await signIn("bob@example.com")).user.uid).toBe(id);
    });

    it("reaches no subscriber, no notification, no webhook delivery and no log", async () => {
        const ann = (await signIn("ann@example.com")).tokens.accessToken;
        const bob = (await signIn("bob@example.com")).tokens.accessToken;
        for (const table of ["deals", "users"]) {
            const made = await send("POST", "/admin/webhooks", { name: table, table, events: ["*"], url: "https://example.invalid/hook" }, ann);
            expect(made.status).toBe(201);
        }
        const frames: string[] = [];
        const ws = new NodeWebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
        await new Promise<void>((resolve, reject) => {
            ws.on("error", reject);
            ws.on("open", () => ws.send(JSON.stringify({ type: "AUTHENTICATE", requestId: "auth", payload: { token: bob } })));
            ws.on("message", raw => {
                frames.push(String(raw));
                if (JSON.parse(String(raw)).requestId !== "auth") return;
                ws.send(JSON.stringify({ type: "subscribe_collection", payload: { path: "deals", subscriptionId: "list" } }));
                ws.send(JSON.stringify({ type: "subscribe_one", payload: { path: "deals", id: "1", subscriptionId: "row" } }));
                ws.send(JSON.stringify({ type: "subscribe_collection", payload: { path: "users", subscriptionId: "people" } }));
                setTimeout(resolve, 500);
            });
        });
        const notified: string[] = [];
        const listener = new pg.Client({ connectionString: container.connectionString });
        await listener.connect();
        listener.on("notification", ({ payload }) => { notified.push(payload ?? ""); });
        await listener.query("LISTEN cora_cdc; LISTEN cora_entity_changes");

        // Beside the server, and through it.
        await admin.query("UPDATE deals SET title = 'by hand', credit_score = 'is-private again' WHERE id = 1");
        await admin.query("UPDATE users SET nickname = 'by hand' WHERE email = 'bob@example.com'");
        await new Promise(resolve => setTimeout(resolve, 1_500));
        expect((await send("PATCH", "/data/deals/1", { title: "by the api" }, ann)).status).toBe(200);
        const { rows: [{ id }] } = await admin.query("SELECT id FROM users WHERE email = 'bob@example.com'");
        expect((await send("PATCH", `/data/users/${id}`, { nickname: "by the api" }, ann)).text).toContain("by the api");
        await new Promise(resolve => setTimeout(resolve, 1_500));
        expect((await send("DELETE", "/data/deals/1", undefined, ann)).status).toBeLessThan(300);
        await new Promise(resolve => setTimeout(resolve, 1_000));
        ws.close();
        await listener.end();

        const live = frames.join("\n");
        for (const seen of ["by hand", "by the api"]) expect(live).toContain(seen);
        expect(live).not.toMatch(WITHHELD);
        const { rows: [{ triggers }] } = await admin.query("SELECT count(*)::int AS triggers FROM pg_trigger WHERE tgname LIKE 'cora_cdc%'");
        expect(triggers > 0 && notified.length > 2).toBe(capture === "trigger");
        expect(notified.join("\n")).not.toMatch(WITHHELD);

        const { rows: queued } = await admin.query("SELECT payload::text AS payload FROM cora.jobs");
        expect(queued.length).toBeGreaterThanOrEqual(3);
        const deliveries = queued.map(({ payload }) => payload).join("\n");
        expect(deliveries).toContain("by the api");
        // An administrator sets webhooks up, and receives what one may read.
        expect(deliveries.replace(/salaryBand|is-for-hr/g, "")).not.toMatch(WITHHELD);
        expect(deliveries).not.toMatch(/password_?hash|\$2[aby]\$|scrypt/i);

        const { rows: logs } = await admin.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'cora' AND c.relkind = 'r' AND c.relname NOT IN ('jobs', 'entity_history')`);
        for (const { name } of logs) {
            const { rows } = await admin.query(`SELECT t::text AS row FROM cora."${name}" t`);
            expect(rows.map(({ row }) => row).join("\n"), name).not.toMatch(/is-private|is-for-hr|is-for-nobody|is-undeclared/);
        }
        const history = await send("GET", "/data/deals/1/history", undefined, bob);
        expect(history.text).not.toMatch(WITHHELD);
        const { rows: entries } = await admin.query("SELECT values::text || coalesce(previous_values::text, '') AS entry FROM cora.entity_history");
        expect(entries.map(({ entry }) => entry).join("\n")).not.toMatch(/is-private|is-undeclared/);
    }, 60_000);
});
