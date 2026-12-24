/**
 * Sessions are judged by one clock, the database's.
 *
 * A sign-out everywhere was dated by the server that did it and compared with
 * the start of a session another server had dated. Where their clocks differed
 * by seconds, a sign-in made on the slower one after a password reset was
 * refused until it caught up, and a sibling refresh token was refused inside
 * its window, or taken after it.
 *
 * Two servers over one Postgres (PGlite, which reads the process's clock: each
 * query is given the database's time and each request its server's).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { createAuthRoutes } from "../../server/src/auth/routes";
import { createAuthLimiters } from "../../server/src/auth/rate-limiter";
import { configureJwt } from "../../server/src/auth/jwt";
import { judgeAccessToken } from "../../server/src/auth/token-revocation";
import { createDeviceLoginStore } from "../../server/src/auth/device-login-store";
import { createOAuthStore } from "../../server/src/mcp/oauth-store";
import { errorHandler } from "../../server/src/api/errors";
import type { HonoEnv } from "../../server/src/api/types";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";
import { createAuthSchema } from "../src/schema/auth-schema";
import { asCorabasePgTable } from "../src/types";

const SECOND = 1000;
const PASSWORD = "Passw0rd-Member";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

let pglite: PGlite;
let repo: PostgresAuthRepository;
let app: Hono<HonoEnv>;
/** The database's time, and how far ahead of it the server now answering runs. */
let databaseNow = 0;
let ahead = 0;
/** The last query asked for: the clock is not moved while one runs. */
let last: Promise<unknown> = Promise.resolve();
const setClock = (fast: number) => jest.setSystemTime(databaseNow + fast);

beforeAll(async () => {
    configureJwt({ secret: "sessions-on-two-clocks-secret-0123456789abcdef", accessExpiresIn: "1h", refreshExpiresIn: "30d" });
    pglite = new PGlite();
    await pglite.waitReady;
    // Every query runs at the database's time, one after another: a request's
    // housekeeping goes on behind its answer.
    const query = pglite.query.bind(pglite);
    jest.spyOn(pglite, "query").mockImplementation((...args: Parameters<PGlite["query"]>) => {
        const run = last.then(async () => {
            if (databaseNow === 0) return query(...args);
            setClock(0);
            try {
                return await query(...args);
            } finally {
                setClock(ahead);
            }
        });
        last = run.catch(() => undefined);
        return run;
    });
    const db = pgliteNodePg(pglite);
    await pglite.exec("CREATE SCHEMA cora; CREATE TABLE cora.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE)");
    await ensureAuthTablesExist(db);
    const schema = createAuthSchema("cora");
    repo = new PostgresAuthRepository(db, {
        users: asCorabasePgTable(schema.users),
        refreshTokens: asCorabasePgTable(schema.refreshTokens),
        passwordResetTokens: asCorabasePgTable(schema.passwordResetTokens),
        userIdentities: asCorabasePgTable(schema.userIdentities),
        magicLinkTokens: asCorabasePgTable(schema.magicLinkTokens)
    });
}, 60_000);

afterAll(async () => {
    await pglite.close();
});

beforeEach(() => {
    databaseNow = Date.now();
    ahead = 0;
    jest.useFakeTimers({
        now: databaseNow,
        doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"]
    });
    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/auth", createAuthRoutes({ authRepo: repo, limiters: createAuthLimiters(), allowRegistration: true }));
});

afterEach(() => {
    jest.useRealTimers();
    databaseNow = 0;
});

/** One request, `at` seconds after the last, to a server whose clock is `skew` seconds ahead. */
async function call(skew: number, method: string, path: string, body?: unknown, token?: string) {
    await last;
    databaseNow += SECOND;
    ahead = skew * SECOND;
    setClock(ahead);
    const res = await app.request(`/auth${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json: { tokens?: { accessToken: string; refreshToken: string }; user?: { uid: string }; error?: { code: string; details?: { mfaToken?: string } } } = await res.json();
    return { status: res.status, code: json.error?.code, uid: json.user?.uid ?? "", access: json.tokens?.accessToken ?? "", refresh: json.tokens?.refreshToken ?? "", mfaToken: json.error?.details?.mfaToken };
}

const signUp = (skew: number, email: string) => call(skew, "POST", "/register", { email, password: PASSWORD });

describe.each([
    { signsIn: 0, signsOut: 30, which: "the server that signs in is 30 s behind" },
    { signsIn: 0, signsOut: -30, which: "the server that signs in is 30 s ahead" },
    { signsIn: 30, signsOut: 30, which: "both are 30 s ahead of the database" },
    { signsIn: -30, signsOut: -30, which: "both are 30 s behind the database" }
])("$which", ({ signsIn, signsOut }) => {
    it("ends the sessions from before a sign-out everywhere, and none from after it", async () => {
        const email = `${randomUUID()}@corp.test`;
        const old = await signUp(signsIn, email);
        expect(old.status).toBe(201);
        expect((await call(signsOut, "DELETE", "/sessions", undefined, old.access)).status).toBe(200);

        for (const skew of [signsIn, signsOut]) {
            expect(await call(skew, "GET", "/me", undefined, old.access)).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
            expect(await call(skew, "POST", "/refresh", { refreshToken: old.refresh })).toMatchObject({ status: 401 });
        }

        const fresh = await call(signsIn, "POST", "/login", { email, password: PASSWORD });
        expect(fresh.status).toBe(200);
        for (const skew of [signsIn, signsOut]) {
            expect(await call(skew, "GET", "/me", undefined, fresh.access)).toMatchObject({ status: 200 });
        }
        const refreshed = await call(signsOut, "POST", "/refresh", { refreshToken: fresh.refresh });
        expect(refreshed.status).toBe(200);
        expect(await call(signsIn, "GET", "/me", undefined, refreshed.access)).toMatchObject({ status: 200 });
    });

    it("ends a session whose refresh was in flight while everything was signed out", async () => {
        const { uid, access } = await signUp(signsIn, `${randomUUID()}@corp.test`);
        const [{ sessionId, sessionStartedAt }] = await repo.listRefreshTokensForUser(uid);
        expect((await call(signsOut, "DELETE", "/sessions", undefined, access)).status).toBe(200);
        // The rotated token, written after the delete.
        const late = randomUUID();
        await repo.createRefreshToken(uid, sha256(late), new Date(databaseNow + 3_600_000), "", "", { id: sessionId ?? "", startedAt: sessionStartedAt ?? new Date(0) });

        expect(await call(signsIn, "GET", "/me", undefined, access)).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
        expect(await call(signsIn, "POST", "/refresh", { refreshToken: late })).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
    });

    it("takes a superseded refresh token for its ten seconds, and no longer", async () => {
        const { refresh } = await signUp(signsIn, `${randomUUID()}@corp.test`);
        expect((await call(signsIn, "POST", "/refresh", { refreshToken: refresh })).status).toBe(200);
        expect((await call(signsOut, "POST", "/refresh", { refreshToken: refresh })).status).toBe(200);
        databaseNow += 15 * SECOND;
        expect(await call(signsOut, "POST", "/refresh", { refreshToken: refresh })).toMatchObject({ status: 401, code: "TOKEN_ALREADY_USED" });
    });
});

it.each([30, -30])("lets a second factor be presented until the next sign-out everywhere, on a server %i s from the database's time", async (skew) => {
    const email = `${randomUUID()}@corp.test`;
    const { uid, access } = await signUp(skew, email);
    const factor = await repo.createMfaFactor(uid, "totp", "sealed");
    await repo.verifyMfaFactor(factor.id);
    expect((await call(skew, "DELETE", "/sessions", undefined, access)).status).toBe(200);

    const { code, mfaToken } = await call(skew, "POST", "/login", { email, password: PASSWORD });
    expect(code).toBe("MFA_REQUIRED");
    expect(await call(skew, "POST", "/mfa/challenge", { factorId: factor.id }, mfaToken)).toMatchObject({ status: 200 });

    // And the next sign-out ends it, though the server's clock says it was before.
    databaseNow += 5 * SECOND;
    await repo.setTokensValidAfter(uid, new Date(databaseNow));
    expect(await call(skew, "POST", "/mfa/challenge", { factorId: factor.id }, mfaToken)).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
});

it("dates a device's approval and an MCP code by the same clock as the sign-out", async () => {
    const driver = { admin: { executeSql: async (sql: string, options?: { params?: unknown[] }) => (await pglite.query<Record<string, unknown>>(sql, options?.params)).rows } };
    const devices = createDeviceLoginStore(driver);
    const grants = createOAuthStore(driver);
    for (const skew of [30, -30]) {
        ahead = skew * SECOND;
        setClock(ahead);
        for (const store of [devices, grants]) expect((await store?.now())?.getTime()).toBe(databaseNow);
    }
});

it("still judges a token that names no session by its own date", async () => {
    const { uid } = await signUp(0, `${randomUUID()}@corp.test`);
    const seconds = Math.floor(databaseNow / 1000);
    await repo.setTokensValidAfter(uid, new Date(databaseNow));
    expect(await judgeAccessToken(repo, { uid, iat: seconds - 5 })).toEqual({ live: false, refusal: "revoked" });
    expect(await judgeAccessToken(repo, { uid, iat: seconds + 5 })).toMatchObject({ live: true });
});
