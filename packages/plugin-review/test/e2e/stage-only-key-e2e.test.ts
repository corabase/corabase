/**
 * E2E: what a key that may only propose can reach, and what an approval runs as.
 *
 * - An `rk_live_` key holding `data:read` and `data:stage` tries to write the
 *   live row through every door the server mounts: REST (create, patch, put,
 *   delete, upsert), bulk, `_batch`, a history revert, the realtime socket,
 *   MCP and the SDK client. The row never moves.
 * - The same key proposes, over the function and over MCP.
 * - An approval runs under the reviewer's own row-level security and the
 *   table's hooks; a change whose row moved on is flagged and refused; one
 *   approved several times at once is applied once.
 * - On a table with a tenant, a proposal belongs to its proposer's tenant, and
 *   a reviewer sees their own tenant's alone.
 *
 * Requires Docker.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Hono } from "hono";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { col, defineTable, policy } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "../../../server-postgres/test/e2e/pg-setup.js";
import { createPostgresAdapter } from "../../../server-postgres/src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../../server-postgres/src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import { generateAccessToken, generateMcpAccessToken } from "../../../server/src/auth/jwt.js";
import { createCorabaseClient } from "../../../client/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import type { AuthRepository } from "../../../server/src/auth/interfaces.js";
import { reviewFunction, reviewTools, type ReviewConfig, type StagedChange } from "../../src/server/index.js";

const JWT_SECRET = "review-stage-only-e2e-secret-long-enough-0123456789";
const PUBLIC_URL = "http://review.test";

const review: ReviewConfig = {
    collections: {
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] },
        sites: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] }
    }
};

/** Every hook that ran on `orders`, with whom it ran as. */
const hooks: string[] = [];

const inEurope = policy.compare(policy.field("region"), "eq", policy.literal("eu"));

const orders = defineTable("orders", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        customer: col.text(),
        region: col.text(),
        total: col.numeric(),
        placed_at: col.timestamp({ withTimezone: true }),
        due: col.date(),
        extra: col.jsonb()
    },
    history: true,
    hooks: {
        beforeSave: ({ values, status, context }) => {
            hooks.push(`beforeSave:${status}:${context.user?.uid}`);
            return typeof values.customer === "string" ? { ...values, customer: values.customer.trim() } : values;
        },
        beforeDelete: ({ context }) => {
            hooks.push(`beforeDelete:${context.user?.uid}`);
        }
    },
    // Everybody named reads every order; `ops` writes the European ones.
    rls: [
        { name: "orders_read", operations: ["select"], roles: ["agent", "ops"] },
        { name: "orders_ops_write", operations: ["insert", "update", "delete"], roles: ["ops"], condition: inEurope, check: inEurope }
    ]
});

const members = defineTable("members", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), user: col.text(), org: col.text() },
    rls: [{ name: "members_read", operations: ["select"], roles: ["agent", "ops"] }]
});

const sites = defineTable("sites", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), org: col.text().readOnly(), name: col.text() },
    tenant: { field: "org", from: { membership: { table: "members", userField: "user", tenantField: "org" } } },
    rls: [{ name: "sites_all", operations: ["select", "insert", "update", "delete"], roles: ["agent", "ops"] }]
});

const ORDER = "11111111-1111-4111-8111-111111111111";
const US_ORDER = "22222222-2222-4222-8222-222222222222";
const FRESH = "99999999-9999-4999-8999-999999999999";
const SEED = { customer: "Ada", region: "eu", total: 100 };

type Frame = { type: string; payload?: { error?: { code?: string }; row?: unknown } };

describe("a key that may only propose (E2E)", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    let origin = "";
    const sockets: WebSocket[] = [];
    const app = new Hono<HonoEnv>();
    // The socket and the SDK client need a port; everything else asks the app.
    const server = createServer((request, response) => {
        void (async () => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const headers = new Headers();
            for (const [name, value] of Object.entries(request.headers)) if (typeof value === "string") headers.set(name, value);
            const answer = await app.request(request.url ?? "/", {
                method: request.method,
                headers,
                ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {})
            });
            response.writeHead(answer.status, Object.fromEntries(answer.headers));
            response.end(Buffer.from(await answer.arrayBuffer()));
        })().catch((error: unknown) => response.writeHead(500).end(String(error)));
    });
    const saved = { NODE_ENV: process.env.NODE_ENV, CORABASE_PUBLIC_URL: process.env.CORABASE_PUBLIC_URL };
    const uid = { admin: "", ops: "", other: "", agent: "" };
    const token = { admin: "", ops: "", other: "", agent: "" };
    let stageKey = "";

    async function call(path: string, credential: string, init: { method?: string; body?: unknown } = {}) {
        const response = await app.request(path, {
            method: init.method ?? "GET",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
        });
        const text = await response.text();
        const json: { data?: unknown; count?: number; error?: { code?: string }; [key: string]: unknown } = text ? JSON.parse(text) : {};
        return { status: response.status, json, code: json.error?.code };
    }

    const changes = "/api/functions/review/changes";
    const propose = async (body: Record<string, unknown>, credential = stageKey) => {
        const answer = await call(changes, credential, { method: "POST", body: { collection: "orders", ...body } });
        expect(answer.status, JSON.stringify(answer.json)).toBe(201);
        return answer.json.data as StagedChange;
    };
    const decide = (id: string, action: "approve" | "reject", credential: string) =>
        call(`${changes}/${id}/${action}`, credential, { method: "POST", body: {} });
    const listed = async (credential: string, slug = "orders") =>
        (await call(`${changes}?collection=${slug}&status=pending`, credential)).json.data as StagedChange[];

    async function stored(id = ORDER) {
        const { rows } = await admin.query("SELECT customer, region, total::int AS total FROM public.orders WHERE id = $1", [id]);
        return rows[0];
    }

    async function mcp(credential: string, method: string, params: Record<string, unknown> = {}) {
        const { json } = await call("/mcp", credential, { method: "POST", body: { jsonrpc: "2.0", id: 1, method, params } });
        return json as { result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] }; error?: unknown };
    }

    /** A socket signed in with a credential, and a `send` that resolves with the answer. */
    async function socketFor(credential: string) {
        const ws = new WebSocket(origin.replace("http", "ws"));
        sockets.push(ws);
        await new Promise<void>((resolve, reject) => {
            ws.addEventListener("open", () => resolve(), { once: true });
            ws.addEventListener("error", () => reject(new Error("The socket did not open.")), { once: true });
        });
        const waiters = new Map<string, (frame: Frame) => void>();
        ws.addEventListener("message", ({ data }) => {
            const frame = JSON.parse(String(data)) as Frame & { requestId?: string };
            if (frame.requestId) waiters.get(frame.requestId)?.(frame);
        });
        let seq = 0;
        const send = (type: string, payload: Record<string, unknown>) => new Promise<Frame>((resolve, reject) => {
            const requestId = `r-${++seq}`;
            const timer = setTimeout(() => reject(new Error(`No answer to ${type}`)), 20_000);
            waiters.set(requestId, frame => {
                clearTimeout(timer);
                resolve(frame);
            });
            ws.send(JSON.stringify({ type, requestId, payload }));
        });
        expect((await send("AUTHENTICATE", { token: credential })).type).toBe("AUTH_SUCCESS");
        return send;
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        process.env.CORABASE_PUBLIC_URL = PUBLIC_URL;
        container = await startPgContainer();
        for (let i = 0; ; i++) {
            try {
                admin = new pg.Client({ connectionString: container.connectionString });
                await admin.connect();
                break;
            } catch (e) {
                if (i >= 10) throw e;
                await new Promise(r => setTimeout(r, 1000));
            }
        }
        connection = createPostgresDatabaseConnection({ connectionString: container.connectionString });
        backend = await initializeCorabaseBackend({
            app,
            server,
            tables: [orders, members, sites],
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: JWT_SECRET },
            history: true,
            surfaces: { mcp: true },
            mcp: { extraTools: reviewTools(review) },
            functions: { review: reviewFunction(review) }
        });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        const repo = backend.auth?.authRepository as AuthRepository | undefined;
        if (!repo) throw new Error("the boot set up no auth repository");
        for (const [name, roles] of [["admin", ["admin"]], ["ops", ["ops"]], ["other", ["ops"]], ["agent", ["agent"]]] as const) {
            const user = await repo.createUser({ email: `${name}@review.test`, emailVerified: true });
            await repo.setUserRoles(user.id, [...roles]);
            uid[name] = user.id;
            token[name] = await generateAccessToken(user.id, [...roles]);
        }
        const minted = await call("/api/admin/api-keys", token.admin, {
            method: "POST",
            // The role `ops` may write orders: what stops the key is its scopes alone.
            body: { name: "outreach", scopes: ["data:read:orders", "data:stage:orders"], roles: ["agent", "ops"] }
        });
        const secret = (minted.json.key as { key?: unknown } | undefined)?.key;
        if (typeof secret !== "string") throw new Error(`no key in ${JSON.stringify(minted.json)}`);
        stageKey = secret;
        await admin.query("INSERT INTO public.members (\"user\", org) VALUES ($1, 'acme'), ($2, 'acme'), ($3, 'rival')", [uid.agent, uid.ops, uid.other]);
    }, 180_000);

    beforeEach(async () => {
        await admin.query("DELETE FROM public.orders");
        await admin.query("DELETE FROM public.sites");
        await admin.query("DELETE FROM cora.staged_changes").catch(() => undefined);
        await admin.query(
            `INSERT INTO public.orders (id, customer, region, total, placed_at, due, extra)
             VALUES ($1, 'Ada', 'eu', 100, '2026-11-01T10:00:00Z', '2026-12-01', '{"b": 1, "a": [1, 2]}'), ($2, 'Grace', 'us', 200, now(), null, null)`,
            [ORDER, US_ORDER]);
        hooks.length = 0;
    });

    afterAll(async () => {
        for (const ws of sockets) ws.close();
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        server.close();
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    /** No door wrote: the seeded row is as it was, and no other appeared. */
    async function expectUntouched() {
        expect(await stored()).toEqual(SEED);
        const { rows } = await admin.query("SELECT count(*)::int AS n FROM public.orders");
        expect(rows[0].n).toBe(2);
        expect(hooks).toEqual([]);
    }

    describe("cannot write the live row", () => {
        const doors: [string, string, string, unknown][] = [
            ["create", "POST", "/orders", { id: FRESH, customer: "X", region: "eu" }],
            ["update", "PATCH", `/orders/${ORDER}`, { total: 1 }],
            ["replace", "PUT", `/orders/${ORDER}`, { total: 1 }],
            ["delete", "DELETE", `/orders/${ORDER}`, undefined],
            ["upsert", "POST", "/orders?on_conflict=id", { id: ORDER, total: 1 }],
            ["bulk create", "POST", "/orders/bulk", { rows: [{ id: FRESH, region: "eu" }] }],
            ["bulk upsert", "POST", "/orders/bulk", { rows: [{ id: ORDER, total: 1 }], upsert: true }],
            ["bulk update", "PATCH", "/orders/bulk", { updates: [{ id: ORDER, data: { total: 1 } }] }],
            ["bulk delete", "POST", "/orders/bulk/delete", { ids: [ORDER] }],
            ["batch create", "POST", "/_batch", { operations: [{ op: "create", table: "orders", values: { id: FRESH } }] }],
            ["batch update", "POST", "/_batch", { operations: [{ op: "update", table: "orders", id: ORDER, values: { total: 1 } }] }],
            ["batch upsert", "POST", "/_batch", { operations: [{ op: "upsert", table: "orders", values: { id: ORDER, total: 1 } }] }],
            ["batch delete", "POST", "/_batch", { operations: [{ op: "delete", table: "orders", id: ORDER }] }]
        ];
        it.each(doors)("REST %s", async (_name, method, path, body) => {
            const answer = await call(`/api/data${path}`, stageKey, { method, body });
            expect(answer.status, JSON.stringify(answer.json)).toBe(403);
            await expectUntouched();
        });

        it("the same requests write with data:write, so it is the scope that refuses them", async () => {
            const answer = await call(`/api/data/orders/${ORDER}`, token.ops, { method: "PATCH", body: { total: 1 } });
            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            expect(await stored()).toMatchObject({ total: 1 });
        });

        it("a history revert", async () => {
            await call(`/api/data/orders/${ORDER}`, token.ops, { method: "PATCH", body: { total: 1 } });
            await call(`/api/data/orders/${ORDER}`, token.ops, { method: "PATCH", body: { total: 100 } });
            const history = await call(`/api/data/orders/${ORDER}/history`, token.admin);
            const entries = history.json.data as { id: string }[];
            expect(entries.length).toBeGreaterThan(0);
            hooks.length = 0;
            for (const entry of entries) {
                const answer = await call(`/api/data/orders/${ORDER}/history/${entry.id}/revert`, stageKey, { method: "POST", body: {} });
                expect(answer.status).toBe(403);
            }
            await expectUntouched();
        });

        it("the realtime socket", async () => {
            const send = await socketFor(stageKey);
            // It is a live, signed-in connection that may read.
            expect((await send("FETCH_ONE", { path: "orders", id: ORDER })).payload?.row).toBeTruthy();
            for (const [type, payload] of [
                ["SAVE", { path: "orders", values: { id: FRESH, region: "eu" }, status: "new" }],
                ["SAVE", { path: "orders", id: ORDER, values: { total: 1 }, status: "existing" }],
                ["SAVE", { path: "orders", values: { id: ORDER, total: 1 }, status: "new", upsert: true }],
                ["DELETE", { row: { id: ORDER, path: "orders" } }],
                ["EXECUTE_SQL", { sql: "UPDATE public.orders SET total = 1", options: {} }]
            ] as const) {
                expect((await send(type, payload)).type, type).toBe("ERROR");
            }
            await expectUntouched();
        });

        it("MCP: it is offered the tool that proposes, and none that write", async () => {
            const tools = (await mcp(stageKey, "tools/list")).result?.tools?.map(tool => tool.name) ?? [];
            expect(tools).toEqual(expect.arrayContaining(["propose_change", "list_proposed_changes"]));
            for (const name of ["create_row", "update_row", "delete_row"]) {
                expect(tools).not.toContain(name);
                const answer = await mcp(stageKey, "tools/call", {
                    name,
                    arguments: { table: "orders", ...(name === "create_row" ? {} : { id: ORDER }), ...(name === "delete_row" ? {} : { data: { total: 1 } }) }
                });
                expect(answer.error !== undefined || answer.result?.isError === true, name).toBe(true);
            }
            await expectUntouched();
        });

        it("the SDK client", async () => {
            const client = createCorabaseClient({ baseUrl: origin, token: stageKey });
            const table = client.data.table("orders");
            expect(await table.findById(ORDER)).toMatchObject({ customer: "Ada" });
            await expect(table.create({ id: FRESH, region: "eu" })).rejects.toMatchObject({ status: 403 });
            await expect(table.update(ORDER, { total: 1 })).rejects.toMatchObject({ status: 403 });
            await expect(table.delete(ORDER)).rejects.toMatchObject({ status: 403 });
            await expectUntouched();
        });

        it("another function, another table's queue, or its own approval", async () => {
            expect((await call("/api/functions/nope", stageKey, { method: "POST", body: {} })).status).toBe(403);
            expect(await call(changes, stageKey, { method: "POST", body: { collection: "sites", operation: "insert", data: { name: "x" } } }))
                .toMatchObject({ status: 403, code: "SCOPE_MISSING" });
            const change = await propose({ operation: "update", recordId: ORDER, data: { total: 5 } });
            expect(await decide(change.id, "approve", stageKey)).toMatchObject({ status: 403, code: "HUMAN_REVIEW_REQUIRED" });
            await expectUntouched();
        });
    });

    describe("proposes", () => {
        it("over MCP as a key, and as an assistant acting for a person who then approves", async () => {
            const args = { table: "orders", operation: "update", id: ORDER, values: { total: 120 }, reason: "Agreed on the phone" };
            const byKey = await mcp(stageKey, "tools/call", { name: "propose_change", arguments: args });
            expect(byKey.result?.isError ?? false, JSON.stringify(byKey)).toBe(false);

            const grant = await generateMcpAccessToken({
                uid: uid.ops, roles: ["ops"], scope: "data:read data:stage", clientId: "assistant", aud: `${PUBLIC_URL}/mcp`, iss: PUBLIC_URL
            }, 3600);
            const byAssistant = await mcp(grant, "tools/call", { name: "propose_change", arguments: { ...args, values: { total: 130 } } });
            expect(byAssistant.result?.isError ?? false, JSON.stringify(byAssistant)).toBe(false);
            await expectUntouched();

            const pending = await listed(token.ops);
            expect(pending.map(change => change.actor_type).sort()).toEqual(["api_key", "mcp_client"]);
            const assistants = pending.find(change => change.actor_type === "mcp_client")!;
            expect(assistants.reason).toBe("Agreed on the phone");
            expect((await decide(assistants.id, "approve", token.ops)).status).toBe(200);
            expect(await stored()).toMatchObject({ total: 130 });
        });
    });

    describe("an approval", () => {
        it("runs the table's hooks as the reviewer", async () => {
            const change = await propose({ operation: "update", recordId: ORDER, data: { customer: "  Ada L.  " } });
            expect(hooks).toEqual([]);
            const answer = await decide(change.id, "approve", token.ops);
            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            expect(await stored()).toMatchObject({ customer: "Ada L." });
            expect(hooks).toEqual([`beforeSave:existing:${uid.ops}`]);

            const removal = await propose({ operation: "delete", recordId: ORDER });
            expect((await decide(removal.id, "approve", token.ops)).status).toBe(200);
            expect(await stored()).toBeUndefined();
            expect(hooks.at(-1)).toBe(`beforeDelete:${uid.ops}`);
        });

        it("is held to the reviewer's own row-level security", async () => {
            const update = await propose({ operation: "update", recordId: US_ORDER, data: { total: 1 } });
            const insert = await propose({ operation: "insert", data: { customer: "Lin", region: "us", total: 9 } });
            // `ops` reads American orders and may not write them.
            for (const change of [update, insert]) {
                expect((await decide(change.id, "approve", token.ops)).status).toBeGreaterThanOrEqual(400);
            }
            expect(await stored(US_ORDER)).toMatchObject({ total: 200 });
            expect((await admin.query("SELECT 1 FROM public.orders WHERE customer = 'Lin'")).rowCount).toBe(0);
            expect(await listed(token.ops)).toHaveLength(2);
            for (const change of [update, insert]) expect((await decide(change.id, "approve", token.admin)).status).toBe(200);
            expect(await stored(US_ORDER)).toMatchObject({ total: 1 });
        });

        it("is refused, and flagged in the queue, once the row has changed", async () => {
            const change = await propose({ operation: "update", recordId: ORDER, data: { total: 5 } });
            const removal = await propose({ operation: "delete", recordId: ORDER });
            // Untouched rows are not flagged, whatever their column types.
            for (const entry of await listed(token.ops)) expect(entry.conflict).toBeUndefined();
            await call(`/api/data/orders/${ORDER}`, token.ops, { method: "PATCH", body: { total: 777 } });
            for (const entry of await listed(token.ops)) {
                expect(entry.conflict).toMatchObject({ reason: "changed", fields: ["total"], current: { total: 777 } });
            }
            for (const id of [change.id, removal.id]) {
                expect(await decide(id, "approve", token.ops)).toMatchObject({ status: 409, code: "STALE_CHANGE" });
            }
            expect(await stored()).toMatchObject({ total: 777 });
            expect(await listed(token.ops)).toHaveLength(2);
        });

        it("made several times at once applies the change once", async () => {
            const change = await propose({ operation: "insert", data: { customer: "Once", region: "eu", total: 1 } });
            const answers = await Promise.all([token.ops, token.other, token.admin, token.ops, token.other].map(who => decide(change.id, "approve", who)));
            expect(answers.filter(answer => answer.status === 200)).toHaveLength(1);
            expect(answers.filter(answer => answer.status === 409)).toHaveLength(4);
            const { rows } = await admin.query("SELECT count(*)::int AS n FROM public.orders WHERE customer = 'Once'");
            expect(rows[0].n).toBe(1);
        });
    });

    describe("a table with a tenant", () => {
        it("keeps a proposal in its proposer's tenant, out of sight of another's reviewer", async () => {
            const change = await propose({ collection: "sites", operation: "insert", data: { name: "Launch" } }, token.agent);
            expect(change.proposed_data).toEqual({ name: "Launch", org: "acme" });
            expect(await listed(token.ops, "sites")).toHaveLength(1);
            expect(await listed(token.other, "sites")).toHaveLength(0);
            expect((await call(`${changes}/count?collection=sites&status=pending`, token.other)).json.count).toBe(0);
            for (const action of ["approve", "reject"] as const) {
                expect(await decide(change.id, action, token.other)).toMatchObject({ status: 404 });
            }
            // An administrator belongs to no tenant; the row still lands in the proposer's.
            const answer = await decide(change.id, "approve", token.admin);
            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            const { rows } = await admin.query("SELECT id, org, name FROM public.sites");
            expect(rows).toMatchObject([{ org: "acme", name: "Launch" }]);

            const update = await propose({ collection: "sites", operation: "update", recordId: rows[0].id, data: { name: "Relaunch" } }, token.agent);
            expect(await listed(token.other, "sites")).toHaveLength(0);
            expect(await decide(update.id, "approve", token.other)).toMatchObject({ status: 404 });
            expect((await decide(update.id, "approve", token.ops)).status).toBe(200);
        });
    });
});
