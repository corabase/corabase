/**
 * The user lists tell nothing they do not serve.
 *
 * `GET /admin/users?orderBy=` sorted by any column of the users table, so a
 * holder of `users:read` read the order of a private one (a password hash, a
 * risk score) off the list, and planting accounts of known value around one
 * read the value. The picker, which serves no roles, matched them in `search`
 * and put who holds one first.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineAuthTable } from "@corabase/types";
import { initializeCorabaseBackend, _resetCorabaseMock, type CorabaseBackend } from "@corabase/server";
import type { HonoEnv } from "../../server/src/api/types";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const SERVICE_KEY = "user-list-order-test-service-key-0123456789";

const users = defineAuthTable("users", {
    schema: "cora",
    columns: {
        id: col.text().primaryKey(),
        email: col.text().notNull(),
        displayName: col.text(),
        roles: col.text().array(),
        passwordHash: col.text().private(),
        riskScore: col.integer().private(),
        creditLimit: col.integer().access({ read: ["admin"] })
    },
    rls: [{ operation: "all", access: "public" }]
});

let db: PGlite;
let backend: CorabaseBackend;
const app = new Hono<HonoEnv>();

async function list(path: string) {
    const response = await app.request(`/api/admin/${path}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}` } });
    const json: { users?: { uid: string }[]; error?: { code: string; message: string } } = await response.json();
    return { status: response.status, uids: json.users?.map(({ uid }) => uid), error: json.error };
}

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [users],
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
        auth: { jwtSecret: "user-list-order-test-jwt-secret-0123456789", serviceKey: SERVICE_KEY },
        rateLimit: { enabled: false }
    });
    await db.exec(`INSERT INTO cora.users (id, email, display_name, roles, password_hash, risk_score, credit_limit, created_at, updated_at) VALUES
        ('a', 'c@example.com', 'Bea', '{}',       'z', 3, 1, '2026-01-01', '2026-01-03'),
        ('b', 'a@example.com', 'Cid', '{editor}', 'y', 1, 3, '2026-01-02', '2026-01-02'),
        ('c', 'b@example.com', 'Ann', '{}',       'x', 2, 2, '2026-01-03', '2026-01-01')`);
}, 60_000);

afterAll(async () => {
    await backend?.shutdown(1_000);
    await db?.close();
    _resetCorabaseMock();
});

describe("GET /admin/users", () => {
    it.each(["riskScore", "risk_score", "creditLimit", "passwordHash", "password_hash", "disabledAt", "tokens_valid_after", "pendingEmail", "metadata", "__proto__", "constructor", "nope"])("refuses to sort by %s", async field => {
        for (const direction of ["asc", "desc"]) {
            const answer = await list(`users?orderBy=${field}&orderDir=${direction}`);
            expect([answer.status, answer.error?.code]).toEqual([400, "INVALID_INPUT"]);
            expect(answer.error?.message).toContain(field);
        }
    });

    // Whoever holds roles comes first, whatever the order: `b` here.
    it.each([
        ["email", ["b", "c", "a"]], ["displayName", ["b", "c", "a"]], ["display_name", ["b", "c", "a"]],
        ["createdAt", ["b", "a", "c"]], ["created_at", ["b", "a", "c"]], ["updatedAt", ["b", "c", "a"]], ["uid", ["b", "a", "c"]], ["id", ["b", "a", "c"]]
    ])("sorts by %s, which it serves", async (field, order) => {
        expect(await list(`users?orderBy=${field}&orderDir=asc`)).toMatchObject({ status: 200, uids: order });
    });

    it("refuses a direction that is none", async () => {
        expect(await list("users?orderBy=email&orderDir=down")).toMatchObject({ status: 400, error: { code: "INVALID_INPUT" } });
    });
});

describe("GET /admin/users/pick", () => {
    it("neither finds a user by a role nor puts who holds one first", async () => {
        expect((await list("users/pick?search=editor")).uids).toEqual([]);
        expect((await list("users/pick")).uids).toEqual(["c", "b", "a"]);
        expect((await list("users/pick?search=cid")).uids).toEqual(["b"]);
        expect((await list("users?search=editor")).uids).toEqual(["b"]);
    });
});
