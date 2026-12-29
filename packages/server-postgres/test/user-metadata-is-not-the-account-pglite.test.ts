/**
 * An account's `metadata` is the app's; the account is not in it.
 *
 * The repository writes a metadata key that names a column of the users table
 * to that column, which is how an app's own columns are filled. Taken from a
 * request's body, that made a holder of `users:write` an administrator:
 * `POST /admin/users { metadata: { roles: ["admin"] } }` wrote `roles`, past
 * the check that nobody grants more than they hold. The whole backend over
 * PGlite, so every door is the one the server mounts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineAuthTable, defineTable, rel } from "@corabase/types";
import { initializeCorabaseBackend, _resetCorabaseMock, type CorabaseBackend } from "@corabase/server";
import type { HonoEnv } from "../../server/src/api/types";
import { AUTH_OWNED_COLUMNS } from "../../server/src/auth/account-metadata";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";
import { resolveAuthHooks } from "../../server/src/auth/auth-hooks";
import type { CreateUserData } from "../../server/src/auth/interfaces";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { AUTH_USERS_COLUMNS } from "../src/schema/auth-users-columns";
import { createAuthSchema } from "../src/schema/auth-schema";
import { asCorabasePgTable } from "../src/types";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const JWT_SECRET = "user-metadata-test-jwt-secret-0123456789";
const SERVICE_KEY = "user-metadata-test-service-key-0123456789";
const PASSWORD = "StrongPassword123!";

const users = defineAuthTable("users", {
    schema: "cora",
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull(),
        displayName: col.text(),
        roles: col.text().array(),
        passwordHash: col.text().private(),
        nickname: col.text(),
        creditLimit: col.integer().access({ write: ["admin"] }),
        riskNote: col.text().private(),
        team: col.integer()
    },
    auth: {
        personalKeys: true,
        roles: { support: { name: "Support", scopes: ["users:read", "users:write"] }, editor: { name: "Editor", scopes: [] } }
    },
    rls: [{ operation: "all", access: "public" }]
});
const teams = defineTable("teams", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { members: rel.hasMany(() => users, { foreignKey: "team" }) },
    rls: [{ operation: "all", access: "public" }]
});

function signed(claims: Record<string, unknown>): string {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iat: now, exp: now + 600, ...claims })}`;
    return `${head}.${createHmac("sha256", JWT_SECRET).update(head).digest("base64url")}`;
}

let db: PGlite;
let backend: CorabaseBackend;
const app = new Hono<HonoEnv>();

/** `body` as JSON text when a string: `__proto__` is a key only JSON.parse makes. */
async function send(bearer: string | undefined, method: string, path: string, body?: unknown) {
    const response = await app.request(`/api${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) })
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : {};
    return { status: response.status, code: json.error?.code, message: json.error?.message, json };
}

const ROOT = "00000000-0000-4000-8000-000000000001";
const SUPPORT = "00000000-0000-4000-8000-000000000002";
const ANN = "00000000-0000-4000-8000-000000000003";

async function stored(id: string, roles: string[]): Promise<string> {
    await db.query("INSERT INTO cora.users (id, email, email_verified, roles) VALUES ($1, $2, true, $3)", [id, `${id}@example.com`, roles]);
    return signed({ uid: id, roles, aal: "aal1" });
}

interface AccountRow {
    roles: string[];
    disabled_at: unknown;
    nickname: string | null;
    credit_limit: number | null;
    risk_note: string | null;
    metadata: Record<string, unknown>;
}
const account = async (email: string) => (await db.query<AccountRow>("SELECT * FROM cora.users WHERE email = $1", [email])).rows[0];

let root: string;
let support: string;
let ann: string;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [users, teams],
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
        auth: {
            jwtSecret: JWT_SECRET,
            serviceKey: SERVICE_KEY,
            allowRegistration: true,
            allowAnonymous: true,
            hooks: {
                beforeUserCreate: async data => {
                    if (data.email.startsWith("staff-")) {
                        return { ...data, metadata: { ...data.metadata, roles: ["editor"], riskNote: "from the hook", creditLimit: 5 } };
                    }
                    if (data.email.startsWith("in-place-")) (data.metadata ??= {}).roles = ["editor"];
                    return data;
                }
            }
        },
        rateLimit: { enabled: false }
    });
}, 60_000);

afterAll(async () => {
    await backend?.shutdown(1_000);
    await db?.close();
    _resetCorabaseMock();
});

beforeEach(async () => {
    await db.exec("DELETE FROM cora.users; DELETE FROM teams;");
    root = await stored(ROOT, ["admin"]);
    support = await stored(SUPPORT, ["support"]);
    ann = await stored(ANN, []);
    await db.exec("INSERT INTO teams (id, name) VALUES (1, 'one')");
});

describe("POST /admin/users", () => {
    const create = (bearer: string, metadata: string) =>
        send(bearer, "POST", "/admin/users", `{"email":"new@example.com","password":"${PASSWORD}","metadata":${metadata}}`);

    it.each([
        ["roles", `["admin"]`], ["ROLES", `["admin"]`], ["Roles", `["admin"]`], ["__proto__", `{"roles":["admin"]}`],
        ["disabledAt", "null"], ["disabled_at", "null"], ["disabled-at", "null"], ["tokensValidAfter", "null"], ["pendingEmail", `"x@example.com"`],
        ["emailChangeToken", `"x"`], ["email_change_sent_at", "null"], ["passwordHash", `"x"`], ["password_hash", `"x"`],
        ["id", `"mine"`], ["emailVerified", "true"], ["metadata", "{}"], ["platformRoles", `["admin"]`]
    ])("refuses metadata.%s, which is auth's own, to everyone", async (key, value) => {
        for (const caller of [support, root, SERVICE_KEY]) {
            const made = await create(caller, `{"${key}":${value}}`);
            expect([made.status, made.code]).toEqual([400, "VALIDATION_EXCLUDED_FIELDS"]);
            expect(made.message).toContain(`metadata.${key}`);
        }
        expect(await account("new@example.com")).toBeUndefined();
    });

    it("refuses it to a key that may only write users", async () => {
        const minted = await send(root, "POST", "/admin/api-keys", { name: "users only", scopes: ["users:write"] });
        const key: string = minted.json.key.key;
        const made = await create(key, `{"roles":["admin"]}`);
        expect([made.status, made.code]).toEqual([400, "VALIDATION_EXCLUDED_FIELDS"]);
        expect(await account("new@example.com")).toBeUndefined();
    });

    it("refuses a private column to everyone, and one a role list closes to those outside it", async () => {
        for (const key of ["riskNote", "risk_note"]) {
            const made = await create(root, `{"${key}":"x"}`);
            expect([key, made.status, made.code]).toEqual([key, 400, "VALIDATION_EXCLUDED_FIELDS"]);
        }
        for (const key of ["creditLimit", "credit_limit"]) {
            const made = await create(support, `{"${key}":1000}`);
            expect([key, made.status, made.code]).toEqual([key, 400, "FIELD_NOT_WRITABLE"]);
            expect(made.message).toContain(`metadata.${key}`);
        }
        expect(await account("new@example.com")).toBeUndefined();
        expect((await create(root, `{"creditLimit":1000}`)).status).toBe(201);
        expect(await account("new@example.com")).toMatchObject({ credit_limit: 1000 });
    });

    it("takes the columns its caller may write, and what names no column", async () => {
        const made = await create(support, `{"nickname":"newt","source":"crm","constructor":"a","toString":"b"}`);
        expect(made.status).toBe(201);
        expect(await account("new@example.com")).toMatchObject({
            nickname: "newt", roles: [], metadata: { source: "crm", constructor: "a", toString: "b" }
        });
    });

    it.each(["[]", `"x"`, "5"])("refuses metadata that is no object: %s", async metadata => {
        expect(await create(root, metadata)).toMatchObject({ status: 400, code: "INVALID_INPUT" });
    });
});

describe("the app's own hook", () => {
    it("still gives an account roles, and any column", async () => {
        const made = await send(undefined, "POST", "/auth/register", { email: "staff-1@example.com", password: PASSWORD });
        expect(made.status).toBe(201);
        expect(made.json.user.roles).toEqual(["editor"]);
        expect(await account("staff-1@example.com")).toMatchObject({ roles: ["editor"], risk_note: "from the hook", credit_limit: 5, metadata: {} });

        const byAdmin = await send(support, "POST", "/admin/users", { email: "staff-2@example.com", password: PASSWORD, metadata: { nickname: "s2" } });
        expect(byAdmin.json.user.roles).toEqual(["editor"]);
        expect(await account("staff-2@example.com")).toMatchObject({ roles: ["editor"], nickname: "s2" });
    });

    it("gives them by changing what it was handed, too", async () => {
        const made = await send(undefined, "POST", "/auth/register", { email: "in-place-1@example.com", password: PASSWORD });
        expect(made.json.user.roles).toEqual(["editor"]);
        const byAdmin = await send(support, "POST", "/admin/users", { email: "in-place-2@example.com", password: PASSWORD, metadata: { nickname: "p2" } });
        expect(byAdmin.json.user.roles).toEqual(["editor"]);
        expect(await account("in-place-2@example.com")).toMatchObject({ roles: ["editor"], nickname: "p2", metadata: {} });
    });

    it("gives them to a guest who registers", async () => {
        const guest = await send(undefined, "POST", "/auth/anonymous", {});
        const linked = await send(guest.json.tokens.accessToken, "POST", "/auth/anonymous/link", { email: "staff-3@example.com", password: PASSWORD });
        expect(linked.json.user.roles).toEqual(["editor"]);
    });
});

describe("roles a request put in metadata, past a beforeUserCreate", () => {
    const asked = (roles: unknown) => ({ email: "n@example.com", metadata: { roles, source: "crm" } });
    /** What `hook` leaves of the roles of `data`: those the store writes. */
    const written = async (hook: (data: CreateUserData) => CreateUserData, data: CreateUserData) =>
        (await resolveAuthHooks({ beforeUserCreate: async given => hook(given) }).beforeUserCreate?.(data))?.roles;
    const own = (data: CreateUserData): Record<string, unknown> => data.metadata ??= {};
    const list = (data: CreateUserData): unknown[] => [own(data).roles].flat();

    it.each<[string, (data: CreateUserData) => CreateUserData]>([
        ["returns it untouched", data => data],
        ["spreads it", data => ({ ...data, displayName: "N" })],
        ["spreads its metadata", data => ({ ...data, metadata: { ...data.metadata, plan: "free" } })],
        ["copies it deeply", data => structuredClone(data)],
        ["changes something else in place", data => { own(data).plan = "free"; return data; }],
        ["puts the same list back in place", data => { own(data).roles = [...list(data)]; return data; }]
    ])("are not the hook's when it %s", async (_how, hook) => {
        for (const roles of [["admin"], ["admin", "editor"], "admin", [["admin"]], [5], null]) {
            expect(await written(hook, asked(roles))).toBeUndefined();
        }
    });

    it.each<[string, (data: CreateUserData) => CreateUserData]>([
        ["sets others in place", data => { own(data).roles = ["editor"]; return data; }],
        ["adds one to the list in place", data => { const roles = own(data).roles; if (Array.isArray(roles)) roles.push("editor"); return data; }],
        ["adds one to a copy", data => ({ ...data, metadata: { ...data.metadata, roles: [...list(data), "editor"] } })]
    ])("stay out when it %s, and the hook's own are given", async (_how, hook) => {
        expect(await written(hook, asked(["admin"]))).toEqual(["editor"]);
    });
});

/** Every other door that carries a user's own words to the users table. */
describe("no other door makes an administrator", () => {
    const escalation = { roles: ["admin"], metadata: { roles: ["admin"], disabledAt: null, riskNote: "x" } };
    const admins = async () => (await db.query<{ id: string }>("SELECT id FROM cora.users WHERE 'admin' = ANY(roles)")).rows.map(row => row.id);

    it.each<[string, () => string | undefined, string, string, unknown]>([
        ["register", () => undefined, "POST", "/auth/register", { email: "n@example.com", password: PASSWORD, ...escalation }],
        ["a guest", () => undefined, "POST", "/auth/anonymous", escalation],
        ["one's own profile", () => ann, "PATCH", "/auth/me", { displayName: "Ann", ...escalation }],
        ["an admin's edit", () => support, "PUT", `/admin/users/${ANN}`, { displayName: "Ann", metadata: escalation.metadata }],
        ["an import", () => support, "POST", "/admin/users/import", { users: [{ email: "n@example.com", metadata: escalation.metadata }] }],
        ["the data API, one's own row", () => ann, "PATCH", `/data/users/${ANN}`, { roles: ["admin"] }],
        ["the data API, a create", () => support, "POST", "/data/users", { email: "n@example.com", ...escalation }],
        ["the data API, in bulk", () => support, "PATCH", "/data/users/bulk", { updates: [{ id: ANN, data: { roles: ["admin"] } }] }],
        ["a batch", () => support, "POST", "/data/_batch", { operations: [{ op: "update", table: "users", id: ANN, values: { roles: ["admin"] } }] }],
        ["a batch that names the role by reference", () => support, "POST", "/data/_batch", {
            operations: [
                { op: "create", table: "teams", values: { id: 2, name: "admin" }, ref: "t" },
                { op: "create", table: "users", values: { email: "n@example.com", roles: [{ $ref: "t.name" }] } }
            ]
        }],
        ["a create through a relation", () => support, "POST", "/data/teams/1/members", { email: "n@example.com", roles: ["admin"] }],
        ["a nested write", () => support, "PATCH", "/data/teams/1", { members: [{ id: ANN, roles: ["admin"] }] }]
    ])("%s", async (_door, bearer, method, path, body) => {
        await send(bearer(), method, path, body);
        expect(await admins()).toEqual([ROOT]);
        expect((await db.query("SELECT 1 FROM cora.users WHERE risk_note IS NOT NULL")).rows).toEqual([]);
    });

    it("and a batch still creates a user whose name is a reference", async () => {
        const made = await send(root, "POST", "/data/_batch", {
            operations: [
                { op: "create", table: "teams", values: { id: 2, name: "Bo" }, ref: "t" },
                { op: "create", table: "users", values: { email: "n@example.com", password: PASSWORD, displayName: { $ref: "t.name" } } }
            ]
        });
        expect([made.status, made.code]).toEqual([200, undefined]);
        expect((await db.query("SELECT display_name FROM cora.users WHERE email = 'n@example.com'")).rows).toEqual([{ display_name: "Bo" }]);
    });
});

describe("PostgresAuthRepository", () => {
    let pglite: PGlite;
    let repo: PostgresAuthRepository;
    beforeAll(async () => {
        pglite = new PGlite();
        await pglite.waitReady;
        const pg = pgliteNodePg(pglite);
        await ensureAuthTablesExist(pg);
        const schema = createAuthSchema("cora");
        repo = new PostgresAuthRepository(pg, {
            users: asCorabasePgTable(schema.users),
            refreshTokens: asCorabasePgTable(schema.refreshTokens),
            passwordResetTokens: asCorabasePgTable(schema.passwordResetTokens),
            userIdentities: asCorabasePgTable(schema.userIdentities),
            magicLinkTokens: asCorabasePgTable(schema.magicLinkTokens)
        });
    }, 60_000);
    afterAll(() => pglite.close());

    const spellings = (column: string) => [...new Set([column, column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()), column.toUpperCase(), column.replace(/_/g, "-")])];
    const row = async (id: string) => {
        const { updated_at: _, metadata: __, ...rest } = (await pglite.query<Record<string, unknown>>("SELECT * FROM cora.users WHERE id = $1", [id])).rows[0];
        return rest;
    };

    it.each(["id", ...AUTH_USERS_COLUMNS.map(({ column }) => column)])("writes no `%s` out of an account's metadata, however spelled", async column => {
        const { id } = await repo.createUser({ email: `${column}@corp.test` });
        const before = await row(id);
        for (const key of spellings(column)) {
            await repo.updateUser(id, { metadata: { [key]: column === "roles" ? ["admin"] : "2020-01-01T00:00:00Z" } });
            expect([key, await row(id)]).toEqual([key, before]);
        }
    });

    it("nor through the prototype `__proto__` names", async () => {
        const metadata: Record<string, unknown> = JSON.parse(`{"__proto__":{"roles":["admin"],"displayName":"x"},"plan":"pro"}`);
        const made = await repo.createUser({ email: "proto@corp.test", metadata });
        await repo.updateUser(made.id, { metadata });
        expect(await repo.getUserRoleIds(made.id)).toEqual([]);
        expect(await repo.getUserById(made.id)).toMatchObject({ displayName: null });
    });

    it("writes the roles its caller names as roles", async () => {
        const { id } = await repo.createUser({ email: "named@corp.test", roles: ["editor"] });
        expect(await repo.getUserRoleIds(id)).toEqual(["editor"]);
        await repo.updateUser(id, { displayName: "R" });
        expect(await repo.getUserRoleIds(id)).toEqual(["editor"]);
        await expect(repo.createUser({ email: "bad@corp.test", roles: ["a,admin"] })).rejects.toMatchObject({ code: "INVALID_ROLE" });
    });
});

it("the route knows every column auth keeps", () => {
    expect(["id", ...AUTH_USERS_COLUMNS.map(({ column }) => column)].filter(column => !AUTH_OWNED_COLUMNS.includes(column))).toEqual([]);
});
