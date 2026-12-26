/**
 * A refresh that was in flight when the user signed out does not bring the
 * session back.
 *
 * `POST /auth/refresh` reads the presented token, checks it, and then does
 * several round trips of work before it writes the rotated token into the same
 * session. A sign-out landing in that window revoked every row of the session,
 * and the refresh then wrote a new, unrevoked row into it and answered 200 —
 * in cookie mode re-setting the cookie, so the sign-out silently did not
 * happen. Password reset closes the same window with the revocation mark;
 * logout and device revoke had nothing.
 *
 * The route now hands the repository the presented token as
 * `session.rotatedFrom`, and a repository that honours it writes only while
 * that token is live (Postgres: `refresh-rotation-after-revoke.test.ts` in
 * server-postgres). This holds the route to its half: it asks, and when the
 * answer is `false` it mints nothing and says the session was revoked.
 */
import { afterEach, beforeEach, describe, it, expect, beforeAll, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { createAuthRoutes } from "../src/auth/routes";
import type { AuthHooks } from "../src/auth/auth-hooks";
import type { AuthRepository, RefreshTokenSession } from "../src/auth/interfaces";
import { configureJwt, hashRefreshToken } from "../src/auth/jwt";
import { MemoryAuthStore } from "./helpers/memory-auth-store";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const HOOKS: AuthHooks = {
    hashPassword: async (password: string) => `hashed:${password}`,
    verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`
};

beforeAll(() => {
    configureJwt({ secret: "refresh-after-sign-out-secret-at-least-32-chars", accessExpiresIn: "1h" });
});

/**
 * The memory store, writing a rotation only while its parent is live — what a
 * repository that honours `rotatedFrom` does — and recording what it was asked.
 */
function honouringStore() {
    const store = new MemoryAuthStore();
    const repo = store.repo();
    const asked: Array<RefreshTokenSession | undefined> = [];
    const write = repo.createRefreshToken.bind(repo);
    const honouring: AuthRepository = {
        ...repo,
        createRefreshToken: async (uid, tokenHash, expiresAt, userAgent, ipAddress, session) => {
            asked.push(session);
            if (session?.rotatedFrom) {
                const parent = store.refreshTokens.find(r => r.tokenHash === session.rotatedFrom);
                if (!parent || parent.revoked) return false;
            }
            await write(uid, tokenHash, expiresAt, userAgent, ipAddress, session);
            return true;
        }
    };
    return { store, repo: honouring, asked };
}

function appFor(repo: AuthRepository) {
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/auth", createAuthRoutes({ authRepo: repo, authHooks: HOOKS, allowRegistration: true }));
    const post = (path: string, body: unknown) => Promise.resolve(app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    }));
    return post;
}

describe("POST /auth/refresh racing a sign-out", () => {
    it("mints nothing into a session signed out while it was in flight, and says so", async () => {
        const { store, repo } = honouringStore();
        const post = appFor(repo);
        const reg = await (await post("/auth/register", { email: "racer@example.test", password: "Str0ng-Passw0rd!" })).json();

        // Hold the refresh after its checks, where the real one spends its
        // round trips, and sign out meanwhile.
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const roles = repo.getUserRoleIds;
        repo.getUserRoleIds = async (uid) => {
            await gate;
            return roles(uid);
        };
        const inFlight = post("/auth/refresh", { refreshToken: reg.tokens.refreshToken });
        await new Promise(resolve => setTimeout(resolve, 10));
        expect((await post("/auth/logout", { refreshToken: reg.tokens.refreshToken })).status).toBe(200);
        release();

        const refreshed = await inFlight;
        expect(refreshed.status).toBe(401);
        expect((await refreshed.json()).error.code).toBe("SESSION_REVOKED");
        expect(store.refreshTokens.filter(row => !row.revoked)).toEqual([]);
    });

    it("rotates as before when nothing intervened, naming the token it replaces", async () => {
        const { repo, asked } = honouringStore();
        const post = appFor(repo);
        const reg = await (await post("/auth/register", { email: "calm@example.test", password: "Str0ng-Passw0rd!" })).json();
        asked.length = 0;

        const refreshed = await post("/auth/refresh", { refreshToken: reg.tokens.refreshToken });

        expect(refreshed.status).toBe(200);
        expect(asked).toHaveLength(1);
        expect(asked[0]?.rotatedFrom).toEqual(expect.any(String));
        // And the token it minted is the one that works next.
        const next = await post("/auth/refresh", { refreshToken: (await refreshed.json()).tokens.refreshToken });
        expect(next.status).toBe(200);
    });

    it("still rotates on a repository that ignores rotatedFrom", async () => {
        const store = new MemoryAuthStore();
        const post = appFor(store.repo());
        const reg = await (await post("/auth/register", { email: "older@example.test", password: "Str0ng-Passw0rd!" })).json();

        expect((await post("/auth/refresh", { refreshToken: reg.tokens.refreshToken })).status).toBe(200);
    });
});

/**
 * A sign-out that took so long to arrive that another tab renewed the session,
 * twice: the row of its token is gone, and with it which session it was. It
 * answered 200 all the same, and the session stayed open on the server.
 */
describe("POST /auth/logout with a token another tab has replaced", () => {
    afterEach(() => { jest.useRealTimers(); });

    async function world() {
        const store = new MemoryAuthStore();
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.route("/auth", createAuthRoutes({ authRepo: store.repo(), authHooks: HOOKS, allowRegistration: true }));
        const post = async (path: string, body: unknown, accessToken?: string) => {
            const res = await app.request(path, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
                body: JSON.stringify(body)
            });
            return { status: res.status, body: await res.json(), headers: [...res.headers] };
        };
        const signUp = async (email: string): Promise<{ uid: string; accessToken: string; refreshToken: string }> => {
            const { body } = await post("/auth/register", { email, password: "Str0ng-Passw0rd!" });
            return { uid: body.user.uid, accessToken: body.tokens.accessToken, refreshToken: body.tokens.refreshToken };
        };
        const open = (uid: string) => store.refreshTokens.filter(row => row.uid === uid && !row.revoked).length > 0;
        /** Signed in, and renewed twice by another tab since: what this one holds has no row. */
        const replaced = async (email: string) => {
            const session = await signUp(email);
            let { refreshToken } = session;
            for (let i = 0; i < 2; i++) {
                refreshToken = (await post("/auth/refresh", { refreshToken })).body.tokens.refreshToken;
                jest.setSystemTime(Date.now() + 11_000);
            }
            const hashes = store.refreshTokens.map(row => row.tokenHash);
            expect(hashes).not.toContain(await hashRefreshToken(session.refreshToken));
            expect(open(session.uid)).toBe(true);
            return session;
        };
        return { post, signUp, replaced, open };
    }
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout", "performance", "hrtime"] });
    });

    it("ends the session the access token beside it names", async () => {
        const w = await world();
        const late = await w.replaced("late@example.test");
        expect(await w.post("/auth/logout", { refreshToken: late.refreshToken }, late.accessToken)).toMatchObject({ status: 200, body: { success: true } });
        expect(w.open(late.uid)).toBe(false);
    });

    it("ends nobody's session by that token alone, or with an access token that has expired", async () => {
        const w = await world();
        const late = await w.replaced("late@example.test");
        await w.post("/auth/logout", { refreshToken: late.refreshToken });
        expect(w.open(late.uid)).toBe(true);
        jest.setSystemTime(Date.now() + 3_600_000);
        await w.post("/auth/logout", { refreshToken: late.refreshToken }, late.accessToken);
        expect(w.open(late.uid)).toBe(true);
    });

    it("tells a stranger who has the token nothing, and leaves the session alone", async () => {
        const w = await world();
        const late = await w.replaced("late@example.test");
        const [one, two] = [await w.signUp("one@example.test"), await w.signUp("two@example.test")];
        const once = await w.post("/auth/logout", { refreshToken: late.refreshToken }, one.accessToken);
        const never = await w.post("/auth/logout", { refreshToken: "0".repeat(80) }, two.accessToken);
        expect(once).toEqual(never);
        expect([w.open(late.uid), w.open(one.uid), w.open(two.uid)]).toEqual([true, false, false]);
    });

    it("ends the one session where the token still has its row", async () => {
        const w = await world();
        const [here, there] = [await w.signUp("here@example.test"), await w.signUp("there@example.test")];
        await w.post("/auth/logout", { refreshToken: here.refreshToken }, there.accessToken);
        expect([w.open(here.uid), w.open(there.uid)]).toEqual([false, true]);
    });
});
