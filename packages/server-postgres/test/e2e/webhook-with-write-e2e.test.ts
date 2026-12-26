/**
 * E2E: a webhook delivery is queued by the write it is about.
 *
 * With a job queue, the delivery's row used to be inserted once the write had
 * committed. A server that lost the database there, or was killed, had stored
 * the change and told nobody: no delivery, no failed job, no line.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import pg from "pg";
import { Hono } from "hono";
import type { LegacyCollectionConfig, LegacyPostgresProperties } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { startLostAnswerRelay, type LostAnswerRelay } from "./lost-answer-relay.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import { tablesFrom } from "../helpers/tables.js";

const JWT_SECRET = "webhook-with-write-e2e-secret-that-is-long-enough-0123456789";
const SERVICE_KEY = "webhook-with-write-e2e-service-key-0123456789abcdef";

const properties: LegacyPostgresProperties = {
    id: { name: "ID", type: "number", isId: "increment" },
    title: { name: "Title", type: "string" }
};
const ordersCollection: LegacyCollectionConfig = { name: "Orders", slug: "orders", table: "orders", properties };
/** Not watched by any webhook. */
const quietCollection: LegacyCollectionConfig = { name: "Quiet", slug: "quiet", table: "quiet", properties };
/** Its hook writes an order, then refuses when told to. */
const nestedCollection: LegacyCollectionConfig = {
    name: "Nested",
    slug: "nested",
    table: "nested",
    properties,
    callbacks: {
        afterSave: async ({ values, context }) => {
            await context.data.orders.create({ title: values.title });
            if (values.title === "refused") throw new Error("not this one");
        }
    }
};

describe("webhook deliveries with a job queue", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let relay: LostAnswerRelay;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;

    async function send(method: string, path: string, body?: unknown) {
        const response = await app.request(`/api${path}`, {
            method,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        return { status: response.status, json: text ? JSON.parse(text) : {} };
    }

    /** The statements a create on `table` sends, one entry per round trip, by what each is for. */
    async function tripsOf(table: string): Promise<string[]> {
        await send("POST", `/data/${table}`, { title: "warm" });
        const query = vi.spyOn(pg.Client.prototype, "query");
        try {
            await send("POST", `/data/${table}`, { title: "counted" });
            const sent = query.mock.calls.map(([config]: unknown[]) => JSON.stringify(config));
            // A sweep of the server's own may land in between.
            return sent.map(text => /insert into \\?"(?:public\\?"\.\\?")?(?:orders|quiet)/i.test(text) ? "write"
                : text.includes("enqueue_job") ? "enqueue" : /"SELECT 1"/.test(text) ? "check" : /"commit"/.test(text) ? "commit" : "")
                .filter(Boolean);
        } finally {
            query.mockRestore();
        }
    }

    /** `EVENT title` of each delivery queued, in order. */
    async function queued(): Promise<string[]> {
        const { rows } = await admin.query<{ said: string }>(
            `SELECT payload->>'event' || ' ' || coalesce(payload->'payload'->'record'->>'title', payload->'payload'->'old_record'->>'title') AS said
               FROM cora.jobs WHERE task = 'corabase.webhook.deliver' ORDER BY created_at, id`
        );
        return rows.map(({ said }) => said);
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        relay = await startLostAnswerRelay(container.connectionString);
        connection = createPostgresDatabaseConnection({ connectionString: relay.url, poolConfig: { max: 4 }, env: {} });
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            ...tablesFrom([ordersCollection, quietCollection, nestedCollection]),
            database: createPostgresAdapter({ connection: connection.db, connectionString: relay.url }),
            auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY },
            jobs: { enabled: true, concurrency: 0 }
        });
        const created = await send("POST", "/admin/webhooks", {
            name: "orders", table: "orders", url: "https://hooks.example.com/orders", events: ["*"], enabled: true
        });
        expect(created.status).toBeLessThan(300);
        // Nothing takes them: what is looked at is what a write queues.
        await backend.jobQueue?.stop();
    }, 180_000);

    beforeEach(async () => {
        relay.setDown(false);
        await admin.query("DELETE FROM cora.jobs");
    });

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await relay?.close();
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it("queues the delivery of a create, an update and a delete", async () => {
        const { json } = await send("POST", "/data/orders", { title: "one" });
        await send("PATCH", `/data/orders/${json.id}`, { title: "two" });
        await send("DELETE", `/data/orders/${json.id}`);
        await expect.poll(queued).toEqual(["INSERT one", "UPDATE two", "DELETE two"]);
    });

    it("the database lost as the write commits: the delivery is there, because the row is", async () => {
        relay.loseAnswerTo(/commit\0/i);
        const answer = send("POST", "/data/orders", { title: "crash" });
        await expect.poll(async () => (await admin.query("SELECT 1 FROM orders WHERE title = 'crash'")).rowCount).toBe(1);
        // What a killed server never gets to do after its commit.
        relay.setDown(true);
        expect((await answer).status).toBe(504);
        expect(await queued()).toEqual(["INSERT crash"]);
    });

    it("a write that is rolled back queues nothing, nor does one a hook's refusal undoes", async () => {
        expect((await send("POST", "/data/nested", { title: "refused" })).status).toBe(400);
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(await queued()).toEqual([]);
        expect((await send("POST", "/data/nested", { title: "kept" })).status).toBe(201);
        await expect.poll(queued).toEqual(["INSERT kept"]);
    });

    it("costs a write one round trip inside its transaction, and a table no webhook names nothing", async () => {
        expect(await tripsOf("quiet")).toEqual(["write"]);
        expect(await tripsOf("orders")).toEqual(["write", "enqueue", "check", "commit"]);
    });

    it("a delivery that cannot be queued because the database is full is the write's 503", async () => {
        await admin.query(`
            CREATE FUNCTION no_room() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'could not extend file' USING ERRCODE = '53100'; END $$;
            CREATE TRIGGER no_room BEFORE INSERT ON cora.jobs FOR EACH ROW EXECUTE FUNCTION no_room();
        `);
        try {
            expect(await send("POST", "/data/orders", { title: "full" })).toMatchObject({ status: 503, json: { error: { code: "DATABASE_DISK_FULL" } } });
            expect((await admin.query("SELECT 1 FROM orders WHERE title = 'full'")).rowCount).toBe(0);
        } finally {
            await admin.query("DROP FUNCTION no_room() CASCADE");
        }
    });
});
