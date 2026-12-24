/**
 * An AI client connected over OAuth acts as the person who approved it, as
 * that person is now. The whole backend over PGlite, with the grant walked
 * from registration to token: what happens to the account — demoted,
 * disabled, deleted, its password changed — reaches the access token in the
 * client's hands, its refresh token and a code nobody has redeemed yet. And
 * no grant makes an administrator.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineAuthTable, defineTable } from "@corabase/types";
import { initializeCorabaseBackend, _resetCorabaseMock, type CorabaseBackend } from "@corabase/server";
import type { HonoEnv } from "../../server/src/api/types";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const JWT_SECRET = "mcp-grant-owner-test-jwt-secret-0123456789";
const SERVICE_KEY = "mcp-grant-owner-test-service-key-0123456789";
const PUBLIC_URL = "https://grants.example.com";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const PASSWORD = "StrongPassword123!";
const NEXT_PASSWORD = "AnotherPassword456!";

const users = defineAuthTable("users", {
    schema: "cora",
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull(),
        displayName: col.text(),
        roles: col.text().array(),
        passwordHash: col.text().private()
    },
    auth: { roles: { support: { name: "Support", scopes: ["users:read", "users:write"] } } },
    rls: [{ operation: "all", access: "public" }]
});
const ledger = defineTable("ledger", {
    columns: { id: col.integer().primaryKey(), entry: col.text() },
    rls: [{ operation: "all", roles: ["admin"] }]
});

let db: PGlite;
let backend: CorabaseBackend;
const app = new Hono<HonoEnv>();
const publicUrlBefore = process.env.CORABASE_PUBLIC_URL;

async function answer(response: Response) {
    const text = await response.text();
    const json = text ? JSON.parse(text) : {};
    return { status: response.status, json };
}

async function send(bearer: string | undefined, method: string, path: string, body?: unknown) {
    return answer(await app.request(`/api${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }));
}

const form = async (path: string, fields: Record<string, string>) => app.request(`/api/oauth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields)
});

interface Unredeemed { clientId: string; code: string; verifier: string }
interface Grant { clientId: string; access: string; refresh: string }

/** Two clients for the whole file: one address may register only so many. */
let connectedClient: string;
let waitingClient: string;
async function register(): Promise<string> {
    const { json } = await send(undefined, "POST", "/oauth/register", {
        client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none"
    });
    return json.client_id;
}

/** A client approved by the holder of `session`, its code not redeemed yet. */
async function approved(session: string, clientId = waitingClient): Promise<Unredeemed> {
    const verifier = randomBytes(32).toString("base64url");
    const page = await app.request(`/api/oauth/authorize?${new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: REDIRECT, state: "s",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
        resource: `${PUBLIC_URL}/mcp`, scope: "data:read data:write data:delete"
    })}`);
    const requestToken = /name="request_token" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
    const decision = await form("/authorize/decision", { request_token: requestToken, session_token: session, decision: "allow" });
    const code = new URL(decision.headers.get("location") ?? "https://none.example").searchParams.get("code");
    if (!code) throw new Error(`no code: ${decision.status} ${await decision.text()}`);
    return { clientId, code, verifier };
}

const redeem = async ({ clientId, code, verifier }: Unredeemed) => answer(await form("/token", {
    grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT
}));
const renew = async ({ clientId, refresh }: Grant) => answer(await form("/token", {
    grant_type: "refresh_token", client_id: clientId, refresh_token: refresh
}));

async function connected(session: string): Promise<Grant> {
    const pending = await approved(session, connectedClient);
    const { status, json } = await redeem(pending);
    if (status !== 200) throw new Error(`not redeemed: ${status} ${JSON.stringify(json)}`);
    return { clientId: pending.clientId, access: json.access_token, refresh: json.refresh_token };
}

/** One tool call: the HTTP status, whether the tool refused, and all it said. */
async function tool(access: string, name: string, args: Record<string, unknown>) {
    const response = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${access}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    });
    const { status, json } = await answer(response);
    return { status, refused: json.result?.isError === true || json.error !== undefined, text: JSON.stringify(json) };
}
const readsLedger = async (access: string) => {
    const { status, text } = await tool(access, "query_table", { table: "ledger" });
    return status === 200 ? text.includes("salaries") : status;
};

interface Person { uid: string; email: string; session: string }
let made = 0;

/** An account with a password, signed in; `roles` as stored. */
async function person(roles: string[]): Promise<Person> {
    const email = `person-${++made}@example.com`;
    const { json } = await send(undefined, "POST", "/auth/register", { email, password: PASSWORD });
    const uid: string = json.user.uid;
    await db.query("UPDATE cora.users SET roles = $2, email_verified = true WHERE id = $1", [uid, roles]);
    const signedIn = await send(undefined, "POST", "/auth/login", { email, password: PASSWORD });
    return { uid, email, session: signedIn.json.tokens.accessToken };
}
const rolesOf = async (uid: string) => (await db.query<{ roles: string[] }>("SELECT roles FROM cora.users WHERE id = $1", [uid])).rows[0]?.roles;
const admins = async () => (await db.query<{ id: string }>("SELECT id FROM cora.users WHERE 'admin' = ANY(roles) ORDER BY id")).rows.map(row => row.id);

let root: Person;
let owner: Person;

beforeAll(async () => {
    process.env.CORABASE_PUBLIC_URL = PUBLIC_URL;
    db = new PGlite();
    await db.waitReady;
    backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [users, ledger],
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
        auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY, allowRegistration: true },
        surfaces: { mcp: true },
        rateLimit: { enabled: false }
    });
    await db.exec("INSERT INTO ledger (id, entry) VALUES (1, 'salaries')");
    connectedClient = await register();
    waitingClient = await register();
}, 60_000);

afterAll(async () => {
    await backend?.shutdown(1_000);
    await db?.close();
    _resetCorabaseMock();
    if (publicUrlBefore === undefined) delete process.env.CORABASE_PUBLIC_URL;
    else process.env.CORABASE_PUBLIC_URL = publicUrlBefore;
});

beforeEach(async () => {
    await db.exec("DELETE FROM cora.users;");
    root = await person(["admin"]);
    owner = await person(["admin"]);
});

describe("a grant after something happened to its owner", () => {
    it("works for an owner nothing happened to", async () => {
        const grant = await connected(owner.session);
        expect(await readsLedger(grant.access)).toBe(true);
        const renewed = await renew(grant);
        expect(renewed.status).toBe(200);
        expect(await readsLedger(renewed.json.access_token)).toBe(true);
    });

    it("reads as the demoted owner does, at once and after a refresh", async () => {
        const grant = await connected(owner.session);
        const pending = await approved(owner.session);
        expect((await send(root.session, "PUT", `/admin/users/${owner.uid}`, { roles: [] })).status).toBe(200);

        expect(await readsLedger(grant.access)).toBe(false);
        for (const issued of [await renew(grant), await redeem(pending)]) {
            if (issued.status !== 200) continue;
            expect(await readsLedger(issued.json.access_token)).toBe(false);
        }
    });

    /** Each ends every session of the account: the grant's three credentials go too. */
    const ENDINGS: Record<string, () => Promise<{ status: number }>> = {
        "an administrator disabled the account": () => send(root.session, "PUT", `/admin/users/${owner.uid}`, { disabled: true }),
        "an administrator deleted the account": () => send(root.session, "DELETE", `/admin/users/${owner.uid}`),
        "the owner changed the password": () => send(owner.session, "POST", "/auth/change-password", { oldPassword: PASSWORD, newPassword: NEXT_PASSWORD }),
        "an administrator reset the password": () => send(root.session, "POST", `/admin/users/${owner.uid}/reset-password`, { password: NEXT_PASSWORD })
    };

    it.each(Object.keys(ENDINGS))("is over when %s", async (ending) => {
        const grant = await connected(owner.session);
        const pending = await approved(owner.session);
        expect(await readsLedger(grant.access)).toBe(true);

        expect((await ENDINGS[ending]()).status).toBe(200);
        expect(await readsLedger(grant.access)).toBe(401);
        expect(await renew(grant)).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
        expect(await redeem(pending)).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
    });

    it("can be made anew with the new password", async () => {
        await send(owner.session, "POST", "/auth/change-password", { oldPassword: PASSWORD, newPassword: NEXT_PASSWORD });
        const again = await send(undefined, "POST", "/auth/login", { email: owner.email, password: NEXT_PASSWORD });
        const grant = await connected(again.json.tokens.accessToken);
        // In the second of the change itself the token is refused, and the
        // client's own refresh answers that.
        const renewed = await renew(grant);
        expect(renewed.status).toBe(200);
        await new Promise(resolve => setTimeout(resolve, 1_000));
        const next = await renew({ ...grant, refresh: renewed.json.refresh_token });
        expect(await readsLedger(next.json.access_token)).toBe(true);
    });
});

describe("no administrator is made", () => {
    const ways: [string, Record<string, unknown>][] = [
        ["roles", { roles: ["admin"] }],
        ["metadata.roles", { metadata: { roles: ["admin"] } }],
        ["metadata.platformRoles", { metadata: { platformRoles: ["admin"] } }]
    ];

    it.each(ways)("through the grant of somebody who may edit users, by %s", async (_way, data) => {
        const helper = await person(["support"]);
        const grant = await connected(helper.session);
        const before = await admins();
        const created = await tool(grant.access, "create_row", { table: "users", data: { email: "made@example.com", ...data } });
        const updated = await tool(grant.access, "update_row", { table: "users", id: helper.uid, data });
        expect([created, updated]).toEqual([expect.objectContaining({ refused: true }), expect.objectContaining({ refused: true })]);
        expect(await admins()).toEqual(before);
        expect(await rolesOf(helper.uid)).toEqual(["support"]);
    });

    it.each(ways)("through an admin's key that may only write data, by %s", async (_way, data) => {
        const target = await person([]);
        const minted = await send(root.session, "POST", "/admin/api-keys", { name: "data only", scopes: ["data:read", "data:write"] });
        const key: string = minted.json.key.key;
        const before = await admins();
        const answers = [
            await send(key, "PATCH", `/data/users/${target.uid}`, data),
            await send(key, "PUT", `/data/users/${target.uid}`, data),
            await send(key, "POST", "/data/users", { email: "made@example.com", ...data })
        ];
        for (const { status } of answers) expect([400, 403]).toContain(status);
        expect(await admins()).toEqual(before);
    });
});

it("a token minted in the very second of a password change does not outlive it", async () => {
    // Renewed again and again, a stolen grant always holds a token of this second.
    const grant = await connected(owner.session);
    const { iat } = JSON.parse(Buffer.from(grant.access.split(".")[1], "base64url").toString());
    expect((await send(root.session, "POST", `/admin/users/${owner.uid}/reset-password`, { password: NEXT_PASSWORD })).status).toBe(200);
    await db.query("UPDATE cora.users SET tokens_valid_after = to_timestamp($2) WHERE id = $1", [owner.uid, iat + 0.9]);
    expect(await readsLedger(grant.access)).toBe(401);
});

describe.each([30, -30])("on a server whose clock is %i s from the database's", (skew) => {
    /** The database's time; PGlite reads this process's clock, so each query is given it. */
    let now: number;
    const serverClock = () => jest.setSystemTime(now + skew * 1_000);
    /** The last query asked for: the clock is not moved while one runs. */
    let last: Promise<unknown> = Promise.resolve();
    const later = async () => {
        await last;
        now += 5_000;
        serverClock();
    };

    beforeEach(() => {
        now = Date.now();
        jest.useFakeTimers({
            now,
            doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"]
        });
        // One after another: a request's housekeeping goes on behind its answer.
        const atDatabaseTime = <T>(work: () => Promise<T>): Promise<T> => {
            const run = last.then(async () => {
                jest.setSystemTime(now);
                try {
                    return await work();
                } finally {
                    serverClock();
                }
            });
            last = run.catch(() => undefined);
            return run;
        };
        const query = db.query.bind(db);
        const exec = db.exec.bind(db);
        jest.spyOn(db, "query").mockImplementation((...args: Parameters<PGlite["query"]>) => atDatabaseTime(() => query(...args)));
        jest.spyOn(db, "exec").mockImplementation((...args: Parameters<PGlite["exec"]>) => atDatabaseTime(() => exec(...args)));
        serverClock();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it("a grant's access token ends with a sign-out everywhere, and one made after it works", async () => {
        const before = await connected(owner.session);
        expect(await readsLedger(before.access)).toBe(true);
        await later();
        expect((await send(owner.session, "DELETE", "/auth/sessions")).status).toBe(200);
        expect(await readsLedger(before.access)).toBe(401);

        await later();
        const again = await send(undefined, "POST", "/auth/login", { email: owner.email, password: PASSWORD });
        const after = await connected(again.json.tokens.accessToken);
        expect(await readsLedger(after.access)).toBe(true);
    });
});
