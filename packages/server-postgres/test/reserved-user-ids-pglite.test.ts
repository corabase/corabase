/**
 * `service`, `anonymous`, `anon` and `default` name callers who are not
 * accounts, and the server, an app's hooks and its policies trust `service` by
 * that name. An account under one of them acted as the service key: signed in,
 * it was served the history of rows that are not its own.
 *
 * No door makes such an account, and one that exists already (written with
 * SQL, or before the ids were refused) acts nowhere. The whole backend over
 * PGlite, so every door is the one the server mounts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineAuthTable, defineTable, rel } from "@corabase/types";
import { hashPassword, initializeCorabaseBackend, _resetCorabaseMock, type CorabaseBackend } from "@corabase/server";
import type { HonoEnv } from "../../server/src/api/types";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const JWT_SECRET = "reserved-user-ids-test-jwt-secret-0123456789";
const SERVICE_KEY = "reserved-user-ids-test-service-key-0123456789";
const PASSWORD = "StrongPassword123!";

const users = defineAuthTable("users", {
    schema: "cora",
    columns: {
        id: col.text().primaryKey(),
        email: col.text().notNull(),
        displayName: col.text(),
        roles: col.text().array(),
        passwordHash: col.text().private(),
        team: col.integer()
    },
    auth: { personalKeys: true },
    rls: [{ operation: "all", access: "public" }]
});
const teams = defineTable("teams", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { members: rel.hasMany(() => users, { foreignKey: "team" }) },
    rls: [{ operation: "all", access: "public" }]
});
const diaries = defineTable("diaries", {
    columns: { id: col.text().primaryKey(), owner: col.text(), body: col.text() },
    history: true,
    defaultPolicies: false,
    rls: [{ operation: "all", ownerField: "owner" }]
});

/** A session token as this backend signs one, for a subject it would not mint one for. */
function signed(claims: Record<string, unknown>): string {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iat: now, exp: now + 600, ...claims })}`;
    return `${head}.${createHmac("sha256", JWT_SECRET).update(head).digest("base64url")}`;
}

let db: PGlite;
let backend: CorabaseBackend;
const app = new Hono<HonoEnv>();

async function send(bearer: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await app.request(`/api${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    const json: { error?: { code?: string }; data?: { values?: { body?: string } }[] } = text ? JSON.parse(text) : {};
    return { status: response.status, code: json.error?.code, json, text };
}

/** An account written with SQL, as no door writes it. */
async function stored(id: string, roles: string[], passwordHash: string | null = null): Promise<string> {
    await db.query(
        `INSERT INTO cora.users (id, email, email_verified, roles, password_hash) VALUES ($1, $2, true, $3, $4)`,
        [id, `${id}@example.com`, roles, passwordHash]
    );
    return signed({ uid: id, roles, aal: "aal1" });
}

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [users, teams, diaries],
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
        auth: {
            jwtSecret: JWT_SECRET,
            serviceKey: SERVICE_KEY,
            allowRegistration: true,
            allowAnonymous: true,
            // An app that keys its accounts by the handle a visitor chose.
            hooks: { beforeUserCreate: async data => data.displayName?.startsWith("@") ? { ...data, id: data.displayName.slice(1) } : data }
        },
        history: true,
        rateLimit: { enabled: false }
    });
}, 60_000);

afterAll(async () => {
    await backend?.shutdown(1_000);
    await db?.close();
    _resetCorabaseMock();
});

beforeEach(async () => {
    await db.exec("DELETE FROM diaries; DELETE FROM cora.users; DELETE FROM teams;");
});

describe("no door makes an account under a reserved id", () => {
    const account = (id: string) => ({ id, email: "new@example.com" });
    const accounts = async () => (await db.query<{ id: string }>("SELECT id FROM cora.users WHERE id <> 'root'")).rows.map(row => row.id);
    let root: string;
    beforeEach(async () => {
        root = await stored("root", ["admin"]);
        await db.exec("INSERT INTO teams (id, name) VALUES (1, 'one')");
    });

    it.each(["service", "anonymous", "anon", "default", "SERVICE", " Service ", "ser\u200bvice", "ｓｅｒｖｉｃｅ", "api-key:1", "platform:1"])("a create of %j", async id => {
        const made = await send(root, "POST", "/data/users", account(id));
        expect([made.status, made.code]).toEqual([400, "INVALID_ID"]);
        expect(await accounts()).toEqual([]);
    });

    it("a visitor's own sign-up, where the app takes the id from what they typed", async () => {
        const made = await send(undefined, "POST", "/auth/register", { email: "new@example.com", password: PASSWORD, displayName: "@service" });
        expect([made.status, made.code]).toEqual([400, "INVALID_ID"]);
        expect(await accounts()).toEqual([]);
        expect((await send(undefined, "POST", "/auth/register", { email: "new@example.com", password: PASSWORD, displayName: "@ann" })).status).toBe(201);
        expect(await accounts()).toEqual(["ann"]);
    });

    it("a bulk create, a batch and a create through a relation", async () => {
        for (const [path, body] of [
            ["/data/users/bulk", { rows: [{ id: "ann", email: "ann@example.com" }, account("service")] }],
            ["/data/_batch", { operations: [{ op: "create", table: "users", values: account("service") }] }],
            ["/data/teams/1/members", account("service")]
        ] as const) {
            const made = await send(root, "POST", path, body);
            expect([path, made.status, made.code]).toEqual([path, 400, "INVALID_ID"]);
        }
        expect(await accounts()).toEqual([]);
    });

    it("the server's own code, an upsert that names the id apart from the row included", async () => {
        const table = backend.corabase.dataAsAdmin.table("users");
        await expect(table.create(account("service"))).rejects.toMatchObject({ code: "INVALID_ID" });
        await expect(backend.driver.save({ path: "users", id: "service", values: { email: "new@example.com" }, status: "new", upsert: true }))
            .rejects.toMatchObject({ code: "INVALID_ID" });
        expect(await accounts()).toEqual([]);
    });

    it("leaves every other id, and every other table's `service` row, alone", async () => {
        expect((await send(root, "POST", "/data/users", account("customer-service"))).status).toBe(201);
        expect((await send(root, "POST", "/data/diaries", { id: "service", owner: "root", body: "x" })).status).toBe(201);
    });
});

describe("an account that already has a reserved id acts nowhere", () => {
    beforeEach(async () => {
        const ann = await stored("ann", []);
        await send(ann, "POST", "/data/diaries", { id: "d", owner: "ann", body: "ann's secret" });
        await send(ann, "DELETE", "/data/diaries/d");
    });

    it.each([["service", []], ["service", ["admin"]], ["default", ["admin"]], ["anonymous", ["admin"]], ["anon", ["admin"]]] as const)("%s with roles %j", async (id, roles) => {
        const token = await stored(id, [...roles], await hashPassword(PASSWORD));
        await db.query("INSERT INTO diaries (id, owner, body) VALUES ('d', $1, 'mine')", [id]);
        expect((await send(token, "GET", "/data/diaries/d/history")).status).toBe(401);
        expect((await send(token, "GET", "/data/diaries")).status).toBe(401);
        expect(await backend.verifyCredential(token)).toBeNull();
        // A provider's spelling of the subject.
        expect((await send(signed({ sub: id, roles: ["admin"] }), "GET", "/data/diaries")).status).toBe(401);

        const login = await send(undefined, "POST", "/auth/login", { email: `${id}@example.com`, password: PASSWORD });
        expect([login.status, login.code]).toEqual([403, "ACCOUNT_DISABLED"]);
    });

    it("does not renew a session it had", async () => {
        await stored("service", ["admin"]);
        const refreshToken = "a".repeat(64);
        await db.query(
            "INSERT INTO cora.refresh_tokens (uid, token_hash, expires_at) VALUES ('service', $1, now() + interval '1 day')",
            [createHash("sha256").update(refreshToken).digest("hex")]
        );
        const renewed = await send(undefined, "POST", "/auth/refresh", { refreshToken });
        expect([renewed.status, renewed.code]).toEqual([401, "ACCOUNT_DISABLED"]);
        expect((await db.query("SELECT 1 FROM cora.refresh_tokens")).rows).toEqual([]);
    });

    it("is edited by an administrator who sends its unchanged id along, and moved to no reserved id", async () => {
        const root = await stored("root", ["admin"]);
        await stored("service", []);
        const nameOf = async () => (await db.query<{ display_name: string }>("SELECT display_name FROM cora.users WHERE id = 'service'")).rows[0]?.display_name;
        const values = (displayName: string) => ({ id: "service", displayName });
        const edits: [string, string, (name: string) => unknown][] = [
            ["PATCH", "/data/users/service", values],
            ["PATCH", "/data/users/bulk", name => ({ updates: [{ id: "service", data: values(name) }] })],
            ["POST", "/data/_batch", name => ({ operations: [{ op: "update", table: "users", id: "service", values: values(name) }] })]
        ];
        for (const [index, [method, path, body]] of edits.entries()) {
            const edited = await send(root, method, path, body(`edit ${index}`));
            expect([path, edited.status, edited.code]).toEqual([path, 200, undefined]);
            expect(await nameOf()).toBe(`edit ${index}`);
        }
        expect(await backend.corabase.dataAsAdmin.table("users").update("service", values("in process"))).toMatchObject({ displayName: "in process" });

        for (const [from, to] of [["ann", "service"], ["service", "default"]]) {
            const moved = await send(root, "PATCH", `/data/users/${from}`, { id: to, displayName: "moved" });
            expect([from, moved.status]).toEqual([from, 400]);
        }
        expect(await nameOf()).toBe("in process");
        const again = await send(root, "POST", "/data/users", { id: "service", email: "again@example.com" });
        expect([again.status, again.code]).toEqual([400, "INVALID_ID"]);
    });

    it("is nobody to act as, or to simulate", async () => {
        const root = await stored("root", ["admin"]);
        await stored("service", ["admin"]);
        await db.exec("INSERT INTO diaries (id, owner, body) VALUES ('d', 'service', 'mine')");
        const history = (headers: Record<string, string>) => send(root, "GET", "/data/diaries/d/history", undefined, headers);
        const impersonated = await history({ "x-corabase-impersonate": "service" });
        expect([impersonated.status, impersonated.code]).toEqual([404, "IMPERSONATION_TARGET_NOT_FOUND"]);
        const roles: Record<string, string>[] = [{ "x-corabase-simulate-role": "admin" }, {}];
        for (const role of roles) {
            const simulated = await history({ ...role, "x-corabase-simulate-user-id": "service" });
            expect([simulated.status, simulated.code]).toEqual([400, "SIMULATION_INVALID"]);
        }
        // Other uids with no account are simulated as before.
        expect((await history({ "x-corabase-simulate-role": "admin", "x-corabase-simulate-user-id": "nobody-yet" })).status).toBe(404);
    });
});

it("the service key itself acts as `service`, over HTTP and in process", async () => {
    await send(SERVICE_KEY, "POST", "/data/diaries", { id: "d", owner: "service", body: "first" });
    await send(SERVICE_KEY, "DELETE", "/data/diaries/d");
    expect((await send(SERVICE_KEY, "POST", "/data/diaries", { id: "d", owner: "service", body: "second" })).status).toBe(201);
    const history = await send(SERVICE_KEY, "GET", "/data/diaries/d/history");
    expect(history.json.data?.map(entry => entry.values?.body)).toContain("first");
    expect(await backend.verifyCredential(SERVICE_KEY)).toMatchObject({ uid: "service", kind: "service-key" });
    expect(await backend.corabase.dataAsAdmin.table("diaries").findById("d")).toMatchObject({ body: "second" });
});

/** `members` has no private column of its own, no history and no hook: its batches are tried as one statement first. */
describe.each(["users", "members"])("an account of %s with a reserved id, imported again", table => {
    const members = defineAuthTable("members", {
        columns: { id: col.text().primaryKey(), email: col.text().notNull().unique(), displayName: col.text() },
        rls: [{ operation: "all", access: "public" }]
    });
    let stand: PgliteStand | undefined;
    beforeAll(async () => {
        if (table === "members") stand = await pgliteStand([members], "");
    });
    afterAll(() => stand?.close());

    it("is updated by an upsert that names it, and by none that would make it", async () => {
        const driver = stand?.driver ?? backend.driver;
        const pg = stand?.db ?? db;
        const at = stand ? "members" : "cora.users";
        await pg.query(`INSERT INTO ${at} (id, email) VALUES ('default', 'default@example.com')`);
        const row = (id: string, displayName: string) => ({ id, email: `${id}@example.com`, displayName });
        const names = async () => (await pg.query<{ id: string; display_name: string }>(`SELECT id, display_name FROM ${at} ORDER BY id`)).rows
            .map(user => `${user.id} ${user.display_name}`);
        const many = (rows: Record<string, unknown>[], options: { upsert?: boolean; onConflict?: string[]; ignoreDuplicates?: boolean } = { upsert: true }) => {
            if (!driver.saveMany) throw new Error("the driver saves no batches");
            return driver.saveMany({ path: table, rows, ...options });
        };

        await many([row("default", "one")]);
        expect(await names()).toEqual(["default one"]);
        await driver.save({ path: table, id: "default", values: { email: "default@example.com", displayName: "apart" }, status: "new", upsert: true });
        expect(await names()).toEqual(["default apart"]);
        await many([row("bob", "two"), row("default", "two")]);
        expect(await names()).toEqual(["bob two", "default two"]);
        await many([row("bob", "x"), row("default", "x")], { upsert: true, ignoreDuplicates: true });
        expect(await names()).toEqual(["bob two", "default two"]);

        // Over HTTP as well, where no auth adapter administers the users. The
        // built-in one takes no upsert of any user.
        const body = { rows: [row("bob", "three"), row("default", "three")], upsert: true };
        if (stand) {
            expect((await stand.rest(testUser({ uid: "root", roles: ["admin"] }), "members/bulk", "POST", body)).status).toBe(200);
            expect(await names()).toEqual(["bob three", "default three"]);
        } else {
            const answer = await send(SERVICE_KEY, "POST", "/data/users/bulk", body);
            expect([answer.status, answer.code]).toEqual([400, "INVALID_CONFLICT_TARGET"]);
        }
        const before = await names();

        // Refused when one would be made, whatever else the import holds, and in a plain create.
        for (const refused of [
            () => many([row("service", "x")]),
            () => many([row("bob", "x"), row("service", "x"), row("default", "x")]),
            () => many([row("SERVICE", "x")], { upsert: true, onConflict: ["email"] }),
            () => many([row("service", "x"), row("anon", "x")], { upsert: true, ignoreDuplicates: true }),
            () => many([row("carl", "x"), row("default", "x")], {})
        ]) await expect(refused()).rejects.toMatchObject({ code: "INVALID_ID" });
        expect(await names()).toEqual(before);
    });
});
