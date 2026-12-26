/**
 * E2E: that a reviewer is shown what an approval does, and that nobody reads or
 * edits the queue past the plugin.
 *
 * - The request role holds nothing on `cora.staged_changes`, after a second
 *   boot as after the first use.
 * - A backend that provisions nothing creates nothing on a review request, and
 *   serves the queue where the table is there.
 *   Over MCP as over HTTP.
 * - An insert is written under the id it is shown with.
 * - A change is compared with its row on every field it sets: a masked column
 *   and a to-many relation too, and whatever an `afterRead` hook shows whom.
 * - An assistant is shown the queue as the person it works for is, and has no
 *   way to decide it.
 * - A pending insert is listed to those whose policies would show them the row.
 *
 * Requires Docker.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Hono } from "hono";
import { createServer } from "node:http";
import { col, defineTable, policy, rel } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "../../../server-postgres/test/e2e/pg-setup.js";
import { createPostgresAdapter } from "../../../server-postgres/src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../../server-postgres/src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import { generateAccessToken, generateMcpAccessToken } from "../../../server/src/auth/jwt.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import type { AuthRepository } from "../../../server/src/auth/interfaces.js";
import { createStagedChangeStore, reviewFunction, reviewTools, type ReviewConfig, type StagedChange, type StagedTableReview } from "../../src/server/index.js";

const JWT_SECRET = "review-integrity-e2e-secret-long-enough-0123456789";
const staged: StagedTableReview = { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops", "finance"] };
const review: ReviewConfig = { collections: { docs: staged, priced: staged, sites: staged } };

const tags = defineTable("tags", {
    columns: { id: col.integer().primaryKey(), label: col.text() },
    rls: [
        { name: "tags_staff", operations: ["select", "insert", "update", "delete"], roles: ["agent", "finance"] },
        { name: "tags_ops", operations: ["select"], roles: ["ops"], condition: policy.compare(policy.field("label"), "neq", policy.literal("secret")) }
    ]
});

const docs = defineTable("docs", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        title: col.text(),
        region: col.text(),
        iban: col.text().access({ read: ["finance"], write: ["agent", "finance"], mask: { kind: "last", keep: 4 } }),
        due: col.timestamp({ withTimezone: true }),
        price: col.numeric({ precision: 10, scale: 2 }),
        meta: col.jsonb()
    },
    relations: { tags: rel.manyToMany(() => tags) },
    rls: [
        { name: "docs_agent", operations: ["select"], roles: ["agent"] },
        { name: "docs_ops", operations: ["select", "insert", "update", "delete"], roles: ["ops"], condition: policy.compare(policy.field("region"), "eq", policy.literal("eu")) },
        { name: "docs_finance", operations: ["select", "insert", "update", "delete"], roles: ["finance"] }
    ]
});

/** A hook that shows a margin to finance alone. */
const priced = defineTable("priced", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), name: col.text(), margin: col.integer() },
    hooks: {
        afterRead: ({ values, context }) => context.user?.roles?.includes("finance") ? values : { ...values, margin: null }
    },
    rls: [{ name: "priced_all", operations: ["select", "insert", "update", "delete"], roles: ["agent", "ops", "finance"] }]
});

const members = defineTable("members", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), user: col.text(), org: col.text() },
    rls: [{ name: "members_read", operations: ["select"], roles: ["agent", "ops", "finance"] }]
});

const sites = defineTable("sites", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), org: col.text(), name: col.text() },
    tenant: { field: "org", from: { membership: { table: "members", userField: "user", tenantField: "org" } } },
    rls: [{ name: "sites_all", operations: ["select", "insert", "update", "delete"], roles: ["agent", "ops"] }]
});

const DOC = "11111111-1111-4111-8111-111111111111";
const PRICED = "22222222-2222-4222-8222-222222222222";
const SITE = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const changes = "/api/functions/review/changes";

describe("what a review rests on (E2E)", () => {
    let container: PgContainer;
    let admin: pg.Client;
    const savedEnv = process.env.NODE_ENV;
    const uid: Record<string, string> = {};
    const token: Record<string, string> = {};
    let stop: (() => Promise<void>) | undefined;
    let app = new Hono<HonoEnv>();
    let blindKey = "";
    /** Reads docs, and may only propose links to tags. */
    let docsKey = "";

    /** A backend over the same database, in place of the one running. */
    async function boot(provision: boolean) {
        await stop?.();
        app = new Hono<HonoEnv>();
        const server = createServer();
        const connection = createPostgresDatabaseConnection({ connectionString: container.connectionString });
        // Where this entry point takes the setting from.
        process.env.CORABASE_PROVISION = String(provision);
        const backend = await initializeCorabaseBackend({
            app,
            server,
            tables: [tags, docs, priced, members, sites],
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: JWT_SECRET },
            surfaces: { mcp: true },
            mcp: { extraTools: reviewTools(review, { panelUrl: "https://shop.test/admin/" }) },
            functions: { review: reviewFunction(review) }
        });
        stop = async () => {
            await backend.shutdown(1_000).catch(() => {});
            _resetCorabaseMock();
            server.close();
            await connection.pool.end().catch(() => {});
            stop = undefined;
        };
        return backend;
    }

    async function call(path: string, credential: string, init: { method?: string; body?: unknown } = {}) {
        const response = await app.request(path, {
            method: init.method ?? "GET",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
        });
        const text = await response.text();
        const json: { data?: unknown; error?: { code?: string; message?: string }; [key: string]: unknown } = text ? JSON.parse(text) : {};
        return { status: response.status, json, code: json.error?.code };
    }
    const proposal = (body: Record<string, unknown>, who = token.agent) => call(changes, who, { method: "POST", body });
    const propose = async (body: Record<string, unknown>, who = token.agent) => {
        const answer = await proposal(body, who);
        expect(answer.status, JSON.stringify(answer.json)).toBe(201);
        return answer.json.data as StagedChange;
    };
    const approve = (id: string, who: string) => call(`${changes}/${id}/approve`, who, { method: "POST", body: {} });
    const listed = async (who: string, slug: string) => {
        const answer = await call(`${changes}?collection=${slug}&status=pending`, who);
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        return answer.json.data as StagedChange[];
    };

    const privileges = async () => (await admin.query(
        `SELECT p AS privilege FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
         WHERE has_table_privilege('cora_user', 'cora.staged_changes', p)`
    )).rows.map(row => row.privilege);

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        // Without one, /mcp is not served.
        process.env.CORABASE_PUBLIC_URL = "http://review.test";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        const backend = await boot(true);
        const repo = backend.auth?.authRepository as AuthRepository | undefined;
        if (!repo) throw new Error("the boot set up no auth repository");
        for (const [name, roles] of [["admin", ["admin"]], ["ops", ["ops"]], ["finance", ["finance"]], ["agent", ["agent"]]] as const) {
            const user = await repo.createUser({ email: `${name}@review.test`, emailVerified: true });
            await repo.setUserRoles(user.id, [...roles]);
            uid[name] = user.id;
            token[name] = await generateAccessToken(user.id, [...roles]);
        }
        const mint = async (name: string, scopes: string[]) => {
            const minted = await call("/api/admin/api-keys", token.admin, { method: "POST", body: { name, scopes, roles: ["agent"] } });
            const { key: secret, id } = (minted.json.key ?? {}) as { key?: unknown; id?: unknown };
            if (typeof secret !== "string") throw new Error(`no key in ${JSON.stringify(minted.json)}`);
            return { secret, id };
        };
        const { secret, id: key } = await mint("blind", ["data:stage:sites"]);
        blindKey = secret;
        docsKey = (await mint("docs", ["data:read:docs", "data:stage:docs", "data:stage:tags"])).secret;
        await admin.query("INSERT INTO public.members (\"user\", org) VALUES ($1, 'acme'), ($1, 'secret-org')", [`api-key:${String(key)}`]);
        await admin.query("INSERT INTO public.members (\"user\", org) VALUES ($1, 'acme')", [uid.agent]);
    }, 180_000);

    beforeEach(async () => {
        await admin.query("DELETE FROM cora.staged_changes").catch(() => undefined);
        for (const table of ["docs", "priced", "sites", "tags"]) await admin.query(`DELETE FROM public.${table}`);
        await admin.query("INSERT INTO public.tags (id, label) VALUES (1, 'one'), (2, 'two'), (3, 'three'), (4, 'secret')");
        await admin.query("INSERT INTO public.docs (id, title, region, iban) VALUES ($1, 'Lease', 'eu', 'DE001234')", [DOC]);
        await admin.query("INSERT INTO public.priced (id, name, margin) VALUES ($1, 'Chair', 7)", [PRICED]);
        await admin.query("INSERT INTO public.sites (id, org, name) VALUES ($1, 'secret-org', 'Hidden')", [SITE]);
    });

    afterAll(async () => {
        await stop?.();
        process.env.NODE_ENV = savedEnv;
        delete process.env.CORABASE_PROVISION;
        delete process.env.CORABASE_PUBLIC_URL;
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    describe("an insert", () => {
        it("is refused when its recordId and its values name different rows", async () => {
            const answer = await proposal({ collection: "docs", operation: "insert", recordId: A, data: { id: B, title: "x", region: "eu" } });
            expect(answer).toMatchObject({ status: 400, code: "RECORD_ID_MISMATCH" });
        });

        it("is written under the recordId it is shown with", async () => {
            const change = await propose({ collection: "docs", operation: "insert", recordId: A, data: { title: "x", region: "eu" } });
            expect((await approve(change.id, token.ops)).status).toBe(200);
            expect((await admin.query("SELECT id FROM public.docs WHERE title = 'x'")).rows).toEqual([{ id: A }]);
        });

        it("is listed, and decided, by those whose policies would show them the row", async () => {
            const us = await propose({ collection: "docs", operation: "insert", data: { title: "us", region: "us" } });
            const eu = await propose({ collection: "docs", operation: "insert", data: { title: "eu", region: "eu" } });
            expect((await listed(token.ops, "docs")).map(change => change.id)).toEqual([eu.id]);
            expect(await approve(us.id, token.ops)).toMatchObject({ status: 404 });
            expect(await listed(token.finance, "docs")).toHaveLength(2);
        });
    });

    it("shows a reviewer dates, amounts and documents as they were", async () => {
        await admin.query("UPDATE public.docs SET due = '2026-11-01T10:00:00Z', price = 12.50, meta = '{\"b\":1,\"a\":[2]}' WHERE id = $1", [DOC]);
        await propose({ collection: "docs", operation: "update", recordId: DOC, data: { title: "Sublease" } });
        const read = async () => (await listed(token.ops, "docs"))[0];
        const before = (await read()).before_data ?? {};
        expect(before).toMatchObject({ title: "Lease", region: "eu", meta: { a: [2], b: 1 } });
        expect(before.due).toBeTruthy();
        expect(Number(before.price)).toBe(12.5);
        expect((await read()).conflict).toBeUndefined();
        await admin.query("UPDATE public.docs SET due = '2027-01-01T10:00:00Z', price = 99 WHERE id = $1", [DOC]);
        const moved = await read();
        expect(moved.before_data).toEqual(before);
        expect([...moved.conflict?.fields ?? []].sort()).toEqual(["due", "price"]);
    });

    it("names who proposed a change by their email, which their token does not carry", async () => {
        const change = await propose({ collection: "docs", operation: "delete", recordId: DOC });
        expect(change.actor_label).toBe("agent@review.test");
    });

    describe("a field the snapshot used to miss", () => {
        it("a masked column is shown as it is to who may read it, and checked for changes", async () => {
            const change = await propose({ collection: "docs", operation: "update", recordId: DOC, data: { iban: "DE009999" } });
            expect(change.before_data?.iban).not.toBe("DE001234");
            expect((await listed(token.finance, "docs"))[0].before_data?.iban).toBe("DE001234");
            await admin.query("UPDATE public.docs SET iban = 'DE005555' WHERE id = $1", [DOC]);
            expect((await listed(token.finance, "docs"))[0].conflict?.fields).toEqual(["iban"]);
            expect(await approve(change.id, token.finance)).toMatchObject({ status: 409, code: "STALE_CHANGE" });
        });

        it("a to-many relation shows the links it replaces, and is checked for changes", async () => {
            const link = async (...ids: number[]) => {
                const answer = await call(`/api/data/docs/${DOC}`, token.finance, { method: "PATCH", body: { tags: ids } });
                expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            };
            await link(2, 3);
            const change = await propose({ collection: "docs", operation: "update", recordId: DOC, data: { tags: [1] } });
            expect((await listed(token.finance, "docs"))[0].before_data?.tags).toEqual([2, 3]);
            await link(2);
            expect((await listed(token.finance, "docs"))[0].conflict?.fields).toEqual(["tags"]);
            expect(await approve(change.id, token.finance)).toMatchObject({ status: 409, code: "STALE_CHANGE" });
            await link(2, 3);
            expect((await approve(change.id, token.finance)).status).toBe(200);
        });
    });

    it("leaves replacing links the reviewer cannot read to someone who can", async () => {
        const linked = await call(`/api/data/docs/${DOC}`, token.finance, { method: "PATCH", body: { tags: [2, 4] } });
        expect(linked.status, JSON.stringify(linked.json)).toBe(200);
        const change = await propose({ collection: "docs", operation: "update", recordId: DOC, data: { tags: [1] } });
        const [seen] = await listed(token.ops, "docs");
        expect(seen.hidden_fields).toEqual(["tags"]);
        expect(seen.before_data?.tags).toEqual([2]);
        expect(await approve(change.id, token.ops)).toMatchObject({ status: 403, code: "CHANGE_NOT_FULLY_VISIBLE" });
        expect((await approve(change.id, token.finance)).status).toBe(200);
    });

    it("does not tell a key which rows are linked in a table it may not read", async () => {
        const linked = await call(`/api/data/docs/${DOC}`, token.finance, { method: "PATCH", body: { tags: [2, 3] } });
        expect(linked.status, JSON.stringify(linked.json)).toBe(200);
        const change = await propose({ collection: "docs", operation: "update", recordId: DOC, data: { tags: [1] } }, docsKey);
        expect(change.before_data).toMatchObject({ title: "Lease" });
        expect(change.before_data).not.toHaveProperty("tags");
        expect((await listed(docsKey, "docs"))[0].before_data).not.toHaveProperty("tags");
        // The reviewer, who reads both tables, is shown them.
        expect((await listed(token.finance, "docs"))[0].before_data?.tags).toEqual([2, 3]);
        expect((await approve(change.id, token.finance)).status).toBe(200);
    });

    describe("a hook that shows each viewer something else", () => {
        it.each([["less", "agent", "finance"], ["more", "finance", "ops"]])(
            "does not make a change stale when its proposer was shown %s than its reviewer",
            async (_what, proposer, reviewer) => {
                const change = await propose({ collection: "priced", operation: "update", recordId: PRICED, data: { name: "Stool" } }, token[proposer]);
                expect((await listed(token[reviewer], "priced"))[0].conflict).toBeUndefined();
                const answer = await approve(change.id, token[reviewer]);
                expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            }
        );

        it("does not have the queue show what it hides", async () => {
            await propose({ collection: "priced", operation: "update", recordId: PRICED, data: { name: "Stool" } }, token.finance);
            expect((await listed(token.ops, "priced"))[0].before_data?.margin ?? null).toBeNull();
            await admin.query("UPDATE public.priced SET margin = 8, name = 'Bench' WHERE id = $1", [PRICED]);
            const [seen] = await listed(token.ops, "priced");
            expect(seen.before_data?.margin ?? null).toBeNull();
            expect(seen.before_data?.name).toBe("Chair");
            expect(seen.conflict?.fields).toContain("name");
        });
    });

    describe("proposing", () => {
        it("tells a key that may not read the table nothing of a row's tenant", async () => {
            const answers = [];
            for (const org of ["acme", "secret-org"]) {
                answers.push(await proposal({ collection: "sites", operation: "update", recordId: SITE, data: { org } }, blindKey));
            }
            expect(JSON.stringify(answers[0].json)).not.toContain("secret-org");
            expect(answers[0].code).toBe(answers[1].code);
            expect(answers[0].status).toBe(answers[1].status);
        });

        it("answers the missing scope before it says which columns there are", async () => {
            expect(await proposal({ collection: "docs", operation: "insert", data: { nope: 1 } }, blindKey))
                .toMatchObject({ status: 403, code: "SCOPE_MISSING" });
        });

        it("names the scope a proposal lacks on a linked table, which is never the one to write it", async () => {
            const minted = await call("/api/admin/api-keys", token.admin, {
                method: "POST",
                body: { name: "no links", scopes: ["data:read:docs", "data:stage:docs"], roles: ["agent"] }
            });
            const { key } = minted.json.key as { key: string };
            const answer = await proposal({ collection: "docs", operation: "update", recordId: DOC, data: { tags: [1] } }, key);
            expect(answer).toMatchObject({ status: 403, code: "SCOPE_MISSING" });
            expect(JSON.stringify(answer.json)).toContain("data:stage:tags");
            expect(JSON.stringify(answer.json)).not.toContain("data:write");
        });

        it("stops at a cap on what one proposer has waiting", async () => {
            await admin.query(`INSERT INTO cora.staged_changes (collection_slug, operation, target_record_id, actor_type, actor_id)
                               SELECT 'docs', 'delete', $1, 'user', $2 FROM generate_series(1, 200)`, [DOC, uid.agent]);
            const one = { collection: "docs", operation: "delete", recordId: DOC };
            expect(await proposal(one)).toMatchObject({ status: 429, code: "TOO_MANY_PENDING" });
            expect((await proposal(one, token.finance)).status).toBe(201);
            await admin.query("UPDATE cora.staged_changes SET status = 'rejected' WHERE actor_id = $1", [uid.agent]);
            expect((await proposal(one)).status).toBe(201);
        });

        it("refuses a batch reference, which an approval could never write", async () => {
            expect(await proposal({ collection: "docs", operation: "insert", data: { region: "eu", meta: { of: { $ref: "order.id" } } } }))
                .toMatchObject({ status: 400, code: "INVALID_STAGED_CHANGE" });
        });
    });

    // The boots, last: each replaces the backend the tests above share.
    describe("cora.staged_changes", () => {
        it("stays out of the request role's reach after another boot", async () => {
            await propose({ collection: "docs", operation: "delete", recordId: DOC });
            expect(await privileges()).toEqual([]);
            await boot(true);
            expect(await privileges()).toEqual([]);
        });

        it("is created once by servers that meet it together", async () => {
            for (let round = 0; round < 5; round++) {
                await admin.query("DROP TABLE cora.staged_changes");
                const clients = await Promise.all(Array.from({ length: 6 }, async () => {
                    const client = new pg.Client({ connectionString: container.connectionString });
                    await client.connect();
                    return client;
                }));
                try {
                    const made = await Promise.allSettled(clients.map(client =>
                        createStagedChangeStore(async (query, params) => (await client.query(query, params)).rows).ensureTable()));
                    expect(made.filter(result => result.status === "rejected")).toEqual([]);
                } finally {
                    await Promise.all(clients.map(client => client.end()));
                }
                expect(await privileges()).toEqual([]);
            }
        });

        it("is used as it is by a role that may not create it", async () => {
            const { rows: [{ role }] } = await admin.query("SELECT current_user AS role");
            await admin.query("DROP ROLE IF EXISTS review_runtime");
            await admin.query("CREATE ROLE review_runtime");
            await admin.query("GRANT USAGE ON SCHEMA cora TO review_runtime");
            await admin.query("GRANT SELECT, INSERT, UPDATE ON cora.staged_changes TO review_runtime");
            await admin.query("SET ROLE review_runtime");
            try {
                const store = createStagedChangeStore(async (query, params) => (await admin.query(query, params)).rows);
                await expect(store.ensureTable()).resolves.toBeUndefined();
                await expect(store.getMany([DOC])).resolves.toEqual([]);
            } finally {
                await admin.query(`SET ROLE "${role}"`);
                await admin.query("DROP OWNED BY review_runtime");
                await admin.query("DROP ROLE review_runtime");
            }
        });

        it("serves the queue without provisioning, and creates nothing when the table is missing", async () => {
            await boot(false);
            await propose({ collection: "docs", operation: "delete", recordId: DOC });
            expect(await listed(token.finance, "docs")).toHaveLength(1);

            await admin.query("DROP TABLE cora.staged_changes");
            await boot(false);
            expect(await proposal({ collection: "docs", operation: "delete", recordId: DOC })).toMatchObject({ status: 503, code: "REVIEW_STORE_MISSING" });
            expect((await admin.query("SELECT to_regclass('cora.staged_changes') AS t")).rows[0].t).toBeNull();
        });

        it("answers an assistant over MCP the same way without provisioning", async () => {
            const tool = async (name: string, args: Record<string, unknown>) => {
                const { json } = await call("/mcp", docsKey, {
                    method: "POST",
                    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }
                });
                const { result } = json as { result?: { isError?: boolean; content?: { text: string }[] } };
                if (!result) throw new Error(JSON.stringify(json));
                return { failed: result.isError === true, text: result.content?.[0]?.text ?? "" };
            };
            const change = { table: "docs", operation: "delete", id: DOC, reason: "Expired" };

            await admin.query("DROP TABLE IF EXISTS cora.staged_changes");
            await boot(false);
            for (const answer of [await tool("propose_change", change), await tool("list_proposed_changes", {})]) {
                expect(answer.failed, answer.text).toBe(true);
                expect(answer.text).toContain("provisioning is off");
            }
            expect((await admin.query("SELECT to_regclass('cora.staged_changes') AS t")).rows[0].t).toBeNull();

            // Made by a backend that provisions, through MCP too, then served by one that does not.
            await boot(true);
            expect(await tool("list_proposed_changes", {})).toMatchObject({ failed: false });
            expect(await privileges()).toEqual([]);
            await boot(false);
            const proposed = await tool("propose_change", change);
            expect(proposed.failed, proposed.text).toBe(false);
            expect((await tool("list_proposed_changes", {})).text).toContain("Expired");
            expect(await listed(token.finance, "docs")).toHaveLength(1);
        });
    });

    describe("the queue in an assistant's app", () => {
        /** A person's connection from an assistant, as the consent page grants it. */
        const connect = async (role: string, scope: string) => {
            const bearer = await generateMcpAccessToken({
                uid: uid[role], roles: [role], scope, clientId: "claude",
                aud: "http://review.test/mcp", iss: "http://review.test"
            }, 600);
            return async (method: string, params: Record<string, unknown>) => {
                const { json } = await call("/mcp", bearer, { method: "POST", body: { jsonrpc: "2.0", id: 1, method, params } });
                const { result } = json as { result?: { isError?: boolean; tools?: { name: string }[]; content?: { text: string }[]; structuredContent?: unknown } };
                if (!result) throw new Error(JSON.stringify(json));
                return result;
            };
        };
        const queue = (rpc: Awaited<ReturnType<typeof connect>>, args: Record<string, unknown> = { table: "docs" }) =>
            rpc("tools/call", { name: "list_review_queue", arguments: args });

        it("is what the panel shows the same person: their rows, their columns", async () => {
            await propose({ collection: "docs", operation: "update", recordId: DOC, data: { iban: "DE009999", title: "Lease 2" }, reason: "New bank" });
            for (const role of ["ops", "finance"]) {
                const shown = (await queue(await connect(role, "data:read"))).structuredContent as { data: StagedChange[]; panel_url?: string };
                expect(shown.data).toEqual(await listed(token[role], "docs"));
                expect(shown.data).toHaveLength(1);
                expect(shown.panel_url).toBe("https://shop.test/admin/c/docs");
            }
            // The masked column is masked here too.
            expect(JSON.stringify(await queue(await connect("ops", "data:read")))).not.toContain("DE009999");
        });

        it("is empty to somebody who neither reviews nor proposed, and refused without a grant to read", async () => {
            await propose({ collection: "docs", operation: "update", recordId: DOC, data: { title: "Lease 2" } });
            expect((await queue(await connect("agent", "data:read"))).structuredContent).toMatchObject({ data: [], meta: { total: 0 } });
            const names = async (scope: string) => (await (await connect("ops", scope))("tools/list", {})).tools?.map(tool => tool.name) ?? [];
            expect(await names("data:stage")).not.toContain("list_review_queue");
            expect(await names("data:read")).toContain("list_review_queue");
        });

        it("pages, and refuses a page it does not serve", async () => {
            for (const title of ["a", "b", "c"]) await propose({ collection: "docs", operation: "update", recordId: DOC, data: { title } });
            const rpc = await connect("ops", "data:read");
            const page = (await queue(rpc, { table: "docs", limit: 2, offset: 2 })).structuredContent as { data: StagedChange[] };
            expect(page).toMatchObject({ meta: { total: 3, limit: 2, offset: 2, hasMore: false } });
            expect(page.data).toHaveLength(1);
            for (const args of [{ table: "docs", limit: 101 }, { table: "docs", offset: -1 }, { table: "docs", limit: "2" }, { table: "members" }]) {
                expect((await queue(rpc, args)).isError, JSON.stringify(args)).toBe(true);
            }
        });

        it("offers no tool that decides, and a person's MCP token does not decide over HTTP either", async () => {
            const change = await propose({ collection: "docs", operation: "update", recordId: DOC, data: { title: "Lease 2" } });
            const all = "data:read data:write data:delete data:stage";
            const names = (await (await connect("ops", all))("tools/list", {})).tools?.map(tool => tool.name) ?? [];
            expect(names.filter(name => /approve|reject|decide/.test(name))).toEqual([]);
            const bearer = await generateMcpAccessToken({
                uid: uid.ops, roles: ["ops"], scope: all, clientId: "claude", aud: "http://review.test/mcp", iss: "http://review.test"
            }, 600);
            expect((await approve(change.id, bearer)).status).toBeGreaterThanOrEqual(400);
            expect(await listed(token.ops, "docs")).toHaveLength(1);
        });
    });
});
