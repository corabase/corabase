/**
 * E2E: a keyed write is done once, however its answer was lost.
 *
 * The answer a key replays used to be stored by a statement of its own, after
 * the write had committed, and any error gave the key back. A connection cut
 * between the two, or a process killed there, left a stored row and a free
 * key, and the retry stored a second one. It is now stored by the write's own
 * transaction.
 *
 * Requires Docker.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Hono } from "hono";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { startLostAnswerRelay, type LostAnswerRelay } from "./lost-answer-relay.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import { tablesFrom } from "../helpers/tables.js";

const JWT_SECRET = "idempotency-outcome-e2e-secret-that-is-long-enough-0123456789";
const SERVICE_KEY = "idempotency-outcome-e2e-service-key-0123456789abcdef";
const COMMIT = /commit\0/i;

const packageRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** A server of its own process that is sent one keyed create, and prints the answer. */
const SERVER_SCRIPT = `
import { createCorabaseBackend } from ${JSON.stringify(path.resolve(packageRoot, "../server/src/index.ts"))};
import { createPostgresAdapter, createPostgresDatabaseConnection } from ${JSON.stringify(path.join(packageRoot, "src/index.ts"))};
import { col, defineTable } from ${JSON.stringify(path.resolve(packageRoot, "../types/src/index.ts"))};
const { db, pool, connectionString } = createPostgresDatabaseConnection({ connectionString: process.env.DATABASE_URL ?? "" });
const backend = await createCorabaseBackend({
    provision: true,
    database: createPostgresAdapter({ connection: db, connectionString }),
    tables: [defineTable("orders", {
        columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), title: col.text() },
        rls: "admin-only"
    })],
    auth: { jwtSecret: ${JSON.stringify(JWT_SECRET)}, serviceKey: ${JSON.stringify(SERVICE_KEY)} }
});
console.log("READY");
await new Promise(resolve => process.stdin.once("data", resolve));
process.stdin.unref();
const answer = await backend.fetch(new Request("http://local/api/data/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "order", Authorization: "Bearer ${SERVICE_KEY}" },
    body: JSON.stringify({ title: "order" })
}));
console.log("ANSWER " + JSON.stringify({ status: answer.status, json: await answer.json() }));
await backend.shutdown();
await pool.end();
`;

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe("a write under an Idempotency-Key whose answer is lost", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let relay: LostAnswerRelay;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;
    /** The titles the `afterSave` hook of `items` saw. */
    const announced: string[] = [];

    const itemsCollection: LegacyCollectionConfig = {
        name: "Items",
        slug: "items",
        table: "items",
        properties: {
            id: { name: "ID", type: "number", isId: "increment" },
            title: { name: "Title", type: "string" },
            views: { name: "Views", type: "number" },
            parent: { name: "Parent", type: "relation", relation: { kind: "belongsTo", target: () => parentsCollection, localKey: "parent_id" } }
        },
        callbacks: {
            afterSave: async ({ values }) => { announced.push(String(values.title)); }
        }
    };
    const parentsCollection: LegacyCollectionConfig = {
        name: "Parents",
        slug: "parents",
        table: "parents",
        properties: {
            id: { name: "ID", type: "number", isId: "increment" },
            name: { name: "Name", type: "string" },
            items: { name: "Items", type: "relation", relation: { kind: "hasMany", target: () => itemsCollection, foreignKeyOnTarget: "parent_id" } }
        }
    };

    interface Answer { status: number; json: Record<string, unknown> & { error?: { code?: string } }; applied: string | null }

    async function send(method: string, path: string, key: string | undefined, body?: unknown): Promise<Answer> {
        const response = await app.request(`/api/data${path}`, {
            method,
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${SERVICE_KEY}`,
                ...(key && { "Idempotency-Key": key })
            },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        return { status: response.status, json: text ? JSON.parse(text) : {}, applied: response.headers.get("Preference-Applied") };
    }

    async function rowsTitled(title: string): Promise<{ id: number; views: string | null }[]> {
        return (await admin.query("SELECT id, views FROM items WHERE title = $1 ORDER BY id", [title])).rows;
    }

    /** As if the claim had been taken `interval` ago. */
    async function backdate(key: string, interval = "2 minutes"): Promise<void> {
        const { rowCount } = await admin.query(
            `UPDATE cora.idempotency_keys SET created_at = created_at - INTERVAL '${interval}' WHERE key = $1`, [key]
        );
        expect(rowCount).toBe(1);
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        relay = await startLostAnswerRelay(container.connectionString);
        connection = createPostgresDatabaseConnection({ connectionString: relay.url, poolConfig: { max: 6 }, env: {} });
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            ...tablesFrom([itemsCollection, parentsCollection]),
            database: createPostgresAdapter({ connection: connection.db, connectionString: relay.url }),
            auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY }
        });
        expect((await send("POST", "/parents", "warm-up", { name: "p" })).status).toBe(201);
    }, 180_000);

    afterEach(() => relay.setDown(false));

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await relay?.close();
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    const row = (title: string) => ({ title, views: 1 });
    /** Each way to write under a key: the request, and what it leaves when done once. */
    const writes: [string, (title: string) => Promise<{ method: string; path: string; body?: unknown; done: () => Promise<void> }>][] = [
        ["a create", async title => ({
            method: "POST", path: "/items", body: row(title),
            done: async () => expect(await rowsTitled(title)).toHaveLength(1)
        })],
        ["a nested create", async title => ({
            method: "POST", path: "/parents/1/items", body: row(title),
            done: async () => expect(await rowsTitled(title)).toHaveLength(1)
        })],
        ["a bulk create", async title => ({
            method: "POST", path: "/items/bulk", body: { rows: [row(title), row(title), row(title)] },
            done: async () => expect(await rowsTitled(title)).toHaveLength(3)
        })],
        ["a batch", async title => ({
            method: "POST", path: "/_batch", body: { operations: [
                { op: "create", table: "items", values: row(title) }, { op: "create", table: "parents", values: { name: title } }
            ] },
            done: async () => expect(await rowsTitled(title)).toHaveLength(1)
        })],
        ["an update", async title => {
            const { json } = await send("POST", "/items", undefined, row(title));
            return {
                method: "PATCH", path: `/items/${json.id}`, body: { views: { $inc: 1 } },
                done: async () => expect(await rowsTitled(title)).toMatchObject([{ views: "2" }])
            };
        }],
        ["a bulk update", async title => {
            const { json } = await send("POST", "/items", undefined, row(title));
            return {
                method: "PATCH", path: "/items/bulk", body: { updates: [{ id: json.id, data: { views: { $inc: 1 } } }] },
                done: async () => expect(await rowsTitled(title)).toMatchObject([{ views: "2" }])
            };
        }],
        ["a filtered update", async title => {
            await send("POST", "/items", undefined, row(title));
            return {
                method: "PATCH", path: "/items/bulk", body: { where: { title: ["==", title] }, data: { views: { $inc: 1 } } },
                done: async () => expect(await rowsTitled(title)).toMatchObject([{ views: "2" }])
            };
        }],
        ["a filtered delete", async title => {
            await send("POST", "/items", undefined, row(title));
            return {
                method: "POST", path: "/items/bulk/delete", body: { where: { title: ["==", title] } },
                done: async () => expect(await rowsTitled(title)).toHaveLength(0)
            };
        }],
        ["a bulk delete", async title => {
            const { json } = await send("POST", "/items", undefined, row(title));
            return {
                method: "POST", path: "/items/bulk/delete", body: { ids: [json.id] },
                done: async () => expect(await rowsTitled(title)).toHaveLength(0)
            };
        }],
        ["a delete", async title => {
            const { json } = await send("POST", "/items", undefined, row(title));
            return {
                method: "DELETE", path: `/items/${json.id}`,
                done: async () => expect(await rowsTitled(title)).toHaveLength(0)
            };
        }]
    ];

    it.each(writes)("%s: the retry replays the first answer", async (name, prepare) => {
        const title = `lost ${name}`;
        const { method, path, body, done } = await prepare(title);
        const plain = await prepare(`plain ${name}`);
        const first = await send(plain.method, plain.path, `plain ${name}`, plain.body);
        expect(first.status).toBeLessThan(300);

        relay.loseAnswerTo(COMMIT);
        expect(await send(method, path, title, body)).toMatchObject({
            status: 504, json: { error: { code: "WRITE_OUTCOME_UNKNOWN", details: { idempotencyKey: title } } }
        });
        await done();
        const retried = await send(method, path, title, body);
        expect(retried.status).toBe(first.status);
        expect(Object.keys(retried.json).sort()).toEqual(Object.keys(first.json).sort());
        await done();
        expect(await send(method, path, title, body)).toEqual(retried);
        await done();
    });

    it("the COMMIT never arrived: the retry does the write, at once", async () => {
        relay.loseAnswerTo(COMMIT, { deliver: false });
        expect((await send("POST", "/items", "undelivered", row("undelivered"))).status).toBe(504);
        expect(await rowsTitled("undelivered")).toHaveLength(0);
        expect((await send("POST", "/items", "undelivered", row("undelivered"))).status).toBe(201);
        expect(await rowsTitled("undelivered")).toHaveLength(1);
    });

    it("the database away before the key can be settled: a retry past the lease replays", async () => {
        relay.loseAnswerTo(COMMIT);
        const answer = send("POST", "/items", "killed", row("killed"));
        await expect.poll(() => rowsTitled("killed")).toHaveLength(1);
        relay.setDown(true);
        expect((await answer).status).toBe(504);
        relay.setDown(false);
        await backdate("killed");
        const [stored] = await rowsTitled("killed");
        expect(await send("POST", "/items", "killed", row("killed"))).toMatchObject({ status: 201, json: { id: stored.id } });
        expect(await rowsTitled("killed")).toHaveLength(1);
    });

    it("the server killed between its write's commit and the answer: a retry past the lease replays", async () => {
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-killed-write-"));
        const script = path.join(workDir, "server.mts");
        fs.writeFileSync(script, SERVER_SCRIPT);
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            NODE_ENV: "development",
            DATABASE_URL: relay.url,
            // `@corabase/*` from this checkout's source, as the vitest aliases do.
            TSX_TSCONFIG_PATH: path.resolve(packageRoot, "../../tsconfig.typecheck.json")
        };
        const start = () => {
            const child = spawn(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx"), script], {
                cwd: workDir, env, stdio: ["pipe", "pipe", "pipe"]
            });
            let output = "";
            child.stdout.on("data", (chunk: Buffer) => { output += String(chunk); });
            child.stderr.on("data", (chunk: Buffer) => { output += String(chunk); });
            const booted = () => expect.poll(() => output, { timeout: 60_000 }).toContain("READY");
            return { child, booted, output: () => output, ended: new Promise(resolve => child.once("close", resolve)) };
        };
        const orders = async () => (await admin.query<{ id: number }>("SELECT id FROM orders")).rows;
        const killed = start();
        try {
            await killed.booted();
            relay.loseAnswerTo(COMMIT, { hold: true });
            killed.child.stdin.write("go");
            await expect.poll(orders, { timeout: 10_000 }).toHaveLength(1);
            killed.child.kill("SIGKILL");
            await killed.ended;
            expect(killed.output()).not.toContain("ANSWER");

            await backdate("order");
            const retry = start();
            await retry.booted();
            retry.child.stdin.write("go");
            await retry.ended;
            const answer = /ANSWER (.*)/.exec(retry.output())?.[1];
            expect(answer, retry.output()).toBeDefined();
            expect(JSON.parse(answer!)).toMatchObject({ status: 201, json: { id: (await orders())[0].id, title: "order" } });
            expect(await orders()).toHaveLength(1);
        } finally {
            killed.child.kill("SIGKILL");
            fs.rmSync(workDir, { recursive: true, force: true });
        }
    }, 120_000);

    it("a write still running when its lease ends is undone if a retry has taken its key: one row, one answer", async () => {
        // The first still waiting, its lease over, and the second in line behind it.
        await admin.query("BEGIN");
        await admin.query("LOCK TABLE items IN SHARE MODE");
        const first = send("POST", "/items", "overtaken", row("overtaken"));
        const other = new pg.Client({ connectionString: container.connectionString });
        await other.connect();
        await expect.poll(async () => (await other.query("SELECT 1 FROM cora.idempotency_keys WHERE key = 'overtaken'")).rowCount).toBe(1);
        await other.query("UPDATE cora.idempotency_keys SET created_at = created_at - INTERVAL '2 minutes' WHERE key = 'overtaken'");
        await other.end();
        const second = send("POST", "/items", "overtaken", row("overtaken"));
        await pause(200);
        await admin.query("COMMIT");
        const answers = await Promise.all([first, second]);
        expect(answers.map(answer => answer.status).sort()).toEqual([201, 409]);
        expect(answers.find(answer => answer.status === 409)?.json.error?.code).toBe("IDEMPOTENCY_KEY_IN_PROGRESS");
        const stored = await rowsTitled("overtaken");
        expect(stored).toHaveLength(1);
        expect(await send("POST", "/items", "overtaken", row("overtaken"))).toMatchObject({ status: 201, json: { id: stored[0].id } });
    });

    it("an answer the database will not store: the write stands, and the retry is told which rows", async () => {
        await admin.query(`
            CREATE FUNCTION too_large() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF octet_length(NEW.response::text) > 2000 THEN
                    RAISE EXCEPTION 'total size of jsonb object elements exceeds the maximum' USING ERRCODE = '54000';
                END IF;
                RETURN NEW;
            END $$;
            CREATE TRIGGER too_large BEFORE UPDATE ON cora.idempotency_keys FOR EACH ROW EXECUTE FUNCTION too_large();
        `);
        try {
            const title = "large ".repeat(500).trim();
            const bulk = { rows: [row(title), row(title)] };
            const first = await send("POST", "/items/bulk", "large bulk", bulk);
            expect(first).toMatchObject({ status: 200, json: { data: [{ title }, { title }] }, applied: null });
            const ids = (await rowsTitled(title)).map(({ id }) => id);
            expect(await send("POST", "/items/bulk", "large bulk", bulk))
                .toEqual({ status: 200, json: { data: ids, meta: { written: 2 } }, applied: "return=minimal" });

            expect((await send("POST", "/items", "large", row(title))).status).toBe(201);
            expect(await send("POST", "/items", "large", row(title))).toMatchObject({ json: {}, applied: "return=minimal" });
            expect(await rowsTitled(title)).toHaveLength(3);
        } finally {
            await admin.query("DROP FUNCTION too_large() CASCADE");
        }
    });

    it("a refused write gives its key back, and its reason is the answer", async () => {
        await admin.query("ALTER TABLE items ADD CONSTRAINT items_no_bad CHECK (title <> 'bad')");
        expect(await send("POST", "/items", "refused", row("bad"))).toMatchObject({ status: 400, json: { error: { code: "PG_23514" } } });
        await admin.query("ALTER TABLE items DROP CONSTRAINT items_no_bad");
        expect((await send("POST", "/items", "refused", row("bad"))).status).toBe(201);
    });

    it("a deferred trigger still runs as the request's role, not as the owner", async () => {
        await admin.query(`
            CREATE TABLE public.seen_role (role text);
            GRANT INSERT ON public.seen_role TO cora_user;
            CREATE FUNCTION note_role() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN INSERT INTO public.seen_role VALUES (current_user); RETURN NULL; END $$;
            CREATE CONSTRAINT TRIGGER note_role AFTER INSERT ON items DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION note_role();
        `);
        expect((await send("POST", "/items", undefined, row("deferred"))).status).toBe(201);
        expect((await send("POST", "/items", "deferred", row("deferred"))).status).toBe(201);
        const { rows } = await admin.query("SELECT role FROM seen_role");
        expect(rows).toHaveLength(2);
        expect(rows[0].role).toMatch(/^cora_user/);
        expect(rows[1].role).toBe(rows[0].role);
        await admin.query("DROP FUNCTION note_role() CASCADE");
    });

    it("runs its hooks once per write that stood", () => {
        expect(announced.filter(title => title === "lost a create")).toHaveLength(1);
    });
});
