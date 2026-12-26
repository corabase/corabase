/**
 * What outlives a session is not given to whoever only holds one.
 *
 * Changing the email address asked for the password, or a recent sign-in, and
 * could still be reached around: a stolen session enrolled a factor of its own
 * and answered it, or linked its own provider and signed in with that, and
 * either opened a session that counted as recent. The same session minted an
 * API key, approved a device or allowed an MCP application, each of which
 * works on after the session is ended.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { createPersonalKeyRoutes } from "../src/auth/api-keys/api-key-routes";
import type { ApiKeyStore } from "../src/auth/api-keys/api-key-store";
import type { OAuthProvider } from "../src/auth/interfaces";
import { configureJwt, generateAccessToken } from "../src/auth/jwt";
import { base32Decode, generateTotp } from "../src/auth/mfa";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { createAccountProof } from "../src/auth/reauthentication";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";
import { memoryDeviceStore } from "./helpers/memory-device-store";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "lasting-access-secret-at-least-32-characters", accessExpiresIn: "1h" }));

const MINUTE = 60_000;
const NEEDS_PASSWORD = { code: "REAUTHENTICATION_REQUIRED", details: { needs: "password" } };
const NEEDS_SIGN_IN = { code: "REAUTHENTICATION_REQUIRED", details: { needs: "recent_sign_in" } };
const CODE = { code: "c", redirectUri: "https://app.test/cb" };

async function world() {
    const verified: string[] = [];
    const provider = (id: string): OAuthProvider<{ code: string }> => ({
        id,
        schema: oauthCodeFlowSchema(),
        verify: async () => { verified.push(id); return { providerId: `${id}-1`, email: "person@corp.com", emailVerified: true }; }
    });
    const limiters = createAuthLimiters();
    const w = await identityWorld({
        allowAnonymous: true,
        limiters,
        oauthProviders: [provider("google"), provider("github")],
        deviceLogin: { store: memoryDeviceStore().store, verificationUrl: "https://app.test/device" }
    });
    const repo = w.store.repo();

    const minted: string[] = [];
    const keyStore: ApiKeyStore = {
        ensureTable: async () => undefined,
        findByKeyHash: async () => null,
        listApiKeys: async () => [],
        getApiKeyById: async () => null,
        updateApiKey: async () => null,
        revokeApiKey: async () => false,
        updateLastUsed: async () => undefined,
        createApiKey: async (request, createdBy) => {
            minted.push(createdBy);
            return {
                id: "k", key: "rk_live_x", key_prefix: "rk_live_", name: request.name, kind: "personal", scopes: request.scopes, roles: [],
                owner_uid: createdBy, created_by: createdBy, rate_limit: null, created_at: "", updated_at: "", last_used_at: null, expires_at: null, revoked_at: null
            };
        }
    };
    const keys = new Hono<HonoEnv>();
    keys.route("/keys", createPersonalKeyRoutes({
        store: keyStore,
        enabled: true,
        resolveRoles: async () => ["admin"],
        proof: createAccountProof({ authRepo: repo, hooks: {
            verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`
        }, limiters })
    }));
    const createKey = async (token: string, body: Record<string, unknown> = {}) => {
        const res = await keys.request("/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ name: "laptop", scopes: ["data:read"], ...body })
        });
        return { status: res.status, json: await res.json() };
    };

    const google = async () => (await w.call("POST", "/auth/google", CODE)).json;
    const age = (uid: string, minutes: number) => {
        for (const row of w.store.refreshTokens) {
            if (row.uid === uid) row.sessionStartedAt = new Date(Date.now() - minutes * MINUTE);
        }
    };
    const enroll = (token: string, body: Record<string, unknown> = {}) => w.call("POST", "/auth/mfa/enroll", body, token);
    const start = (token: string, body: Record<string, unknown> = {}, id = "github") => w.call("POST", `/auth/link/${id}/start`, body, token);
    const link = (token: string, body: Record<string, unknown> = {}, id = "github") => w.call("POST", `/auth/link/${id}`, { ...CODE, ...body }, token);
    const approve = async (token: string, body: Record<string, unknown> = {}) => {
        const { userCode, deviceCode } = (await w.call("POST", "/auth/device", { clientName: "CLI" })).json;
        return { ...await w.call("POST", "/auth/device/approve", { userCode, ...body }, token), deviceCode };
    };
    const withFactor = async (uid: string) => {
        await repo.verifyMfaFactor((await repo.createMfaFactor(uid, "totp", "secret")).id);
    };
    return { ...w, repo, verified, minted, createKey, google, age, enroll, start, link, approve, withFactor };
}

describe("enrolling the first second factor", () => {
    it("asks an account with a password for it, however recent the sign-in", async () => {
        const w = await world();
        const { user, tokens } = await w.member("me@corp.com");
        expect((await w.enroll(tokens.accessToken)).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await w.enroll(tokens.accessToken, { password: "Wrong-Passw0rd" })).json.error.code).toBe("INVALID_CREDENTIALS");
        expect(await w.repo.getMfaFactors(user.uid)).toEqual([]);
        expect((await w.enroll(tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBe(201);
    });

    it("asks an account without one for a recent sign-in", async () => {
        const w = await world();
        const { user, tokens } = await w.google();
        w.age(user.uid, 11);
        expect((await w.enroll(tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
        w.age(user.uid, 9);
        expect((await w.enroll(tokens.accessToken)).status).toBe(201);
    });

    // A clock ahead of this one, or a start read in the wrong zone.
    it("takes no session that says it begins hours from now for a recent one", async () => {
        const w = await world();
        const { user, tokens } = await w.google();
        w.age(user.uid, -5 * 60);
        expect((await w.enroll(tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
        w.age(user.uid, -2);
        expect((await w.enroll(tokens.accessToken)).status).toBe(201);
    });

    it("no longer turns an old session into a recent one", async () => {
        const w = await world();
        const { user, tokens } = await w.google();
        w.age(user.uid, 60);
        const enrolled = await w.enroll(tokens.accessToken);
        // What a thief did next, had it been given a factor.
        const secret = enrolled.json.totp?.secret;
        if (secret) {
            const code = generateTotp(base32Decode(secret));
            await w.call("POST", "/auth/mfa/verify", { factorId: enrolled.json.factor.id, code }, tokens.accessToken);
        }
        expect(enrolled.status).toBe(403);
        expect(await w.repo.hasVerifiedMfaFactors(user.uid)).toBe(false);
    });

    it("asks nothing more for another factor than the first one", async () => {
        const w = await world();
        const { user } = await w.member("me@corp.com");
        await w.withFactor(user.uid);
        expect((await w.enroll(await generateAccessToken(user.uid, []), { password: MEMBER_PASSWORD })).json.error.code).toBe("AAL2_REQUIRED");
        expect((await w.enroll(await generateAccessToken(user.uid, [], "aal2"))).status).toBe(201);
    });

    it("asks a guest for nothing: it has nothing to show", async () => {
        const w = await world();
        const { user, tokens } = (await w.call("POST", "/auth/anonymous")).json;
        w.age(user.uid, 60);
        expect((await w.enroll(tokens.accessToken)).status).toBe(201);
    });
});

describe("linking a provider", () => {
    it("asks for the password at the start, and takes the proof after the redirect", async () => {
        const w = await world();
        const { user, tokens } = await w.member("me@corp.com");
        expect((await w.link(tokens.accessToken)).json.error).toMatchObject(NEEDS_PASSWORD);
        // Refused before the one-time code was spent.
        expect(w.verified).toEqual([]);
        expect((await w.start(tokens.accessToken)).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await w.start(tokens.accessToken, { password: "Wrong-Passw0rd" })).json.error.code).toBe("INVALID_CREDENTIALS");

        const started = await w.start(tokens.accessToken, { password: MEMBER_PASSWORD });
        expect(started.status).toBe(200);
        expect(Date.parse(started.json.expiresAt) - Date.now()).toBeGreaterThan(9 * MINUTE);
        const linked = await w.link(tokens.accessToken, { linkProof: started.json.linkProof });
        expect(linked.json).toMatchObject({ success: true, alreadyLinked: false });
        expect((await w.repo.getUserIdentities(user.uid)).map(identity => identity.provider)).toEqual(["github"]);
    });

    it("takes a sign-in that was recent when the flow started, though it no longer is", async () => {
        const w = await world();
        const { user, tokens } = await w.google();
        w.age(user.uid, 9);
        const { linkProof } = (await w.start(tokens.accessToken)).json;
        w.age(user.uid, 12);
        expect((await w.link(tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
        expect((await w.link(tokens.accessToken, { linkProof })).json).toMatchObject({ success: true });
    });

    it("takes a recent sign-in without a start, where there is no password", async () => {
        const w = await world();
        const { tokens } = await w.google();
        expect((await w.link(tokens.accessToken)).json).toMatchObject({ success: true });
    });

    it("takes the proof for its own provider, session and account, and for ten minutes", async () => {
        const w = await world();
        const me = await w.member("me@corp.com");
        const other = await w.member("other@corp.com");
        const { linkProof } = (await w.start(me.tokens.accessToken, { password: MEMBER_PASSWORD })).json;

        expect((await w.link(me.tokens.accessToken, { linkProof }, "google")).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await w.link(other.tokens.accessToken, { linkProof })).json.error).toMatchObject(NEEDS_PASSWORD);
        const again = (await w.call("POST", "/auth/login", { email: "me@corp.com", password: MEMBER_PASSWORD })).json;
        expect((await w.link(again.tokens.accessToken, { linkProof })).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await w.link(me.tokens.accessToken, { linkProof: me.tokens.accessToken })).json.error).toMatchObject(NEEDS_PASSWORD);

        const now = Date.now();
        const clock = jest.spyOn(Date, "now").mockImplementation(() => now + 11 * MINUTE);
        try {
            expect((await w.link(me.tokens.accessToken, { linkProof })).json.error).toMatchObject(NEEDS_PASSWORD);
        } finally {
            clock.mockRestore();
        }
        expect(w.verified).toEqual([]);
    });

    it("needs the second factor where there is one", async () => {
        const w = await world();
        const { user, tokens } = await w.member("me@corp.com");
        await w.withFactor(user.uid);
        expect((await w.start(tokens.accessToken, { password: MEMBER_PASSWORD })).json.error.code).toBe("AAL2_REQUIRED");
    });

    it("gives one identity to one of two that link it at the same moment", async () => {
        for (const kind of ["guests", "accounts"] as const) {
            const w = await world();
            const callers = kind === "guests"
                ? [(await w.call("POST", "/auth/anonymous")).json, (await w.call("POST", "/auth/anonymous")).json]
                : [await w.member("one@corp.com"), await w.member("two@corp.com")];
            const bodies = await Promise.all(callers.map(async ({ tokens }) => kind === "guests"
                ? {}
                : { linkProof: (await w.start(tokens.accessToken, { password: MEMBER_PASSWORD })).json.linkProof }));

            const answers = await Promise.all(callers.map(({ tokens }, i) => w.link(tokens.accessToken, bodies[i])));

            expect(answers.map(({ status, json }) => [status, json.error?.code]).sort()).toEqual([[200, undefined], [409, "IDENTITY_ALREADY_LINKED"]]);
            const loser = callers[answers.findIndex(answer => answer.status === 409)].user.uid;
            expect(w.store.providersOf(loser)).toEqual([]);
            // Left as it was: a guest made an account here would have no way in.
            expect(w.store.users.get(loser)?.isAnonymous).toBe(kind === "guests");
        }
    });

    it("asks a guest for nothing, whose upgrade it is", async () => {
        const w = await world();
        const { user, tokens } = (await w.call("POST", "/auth/anonymous")).json;
        w.age(user.uid, 60);
        expect((await w.link(tokens.accessToken)).json).toMatchObject({ success: true, user: { uid: user.uid, isAnonymous: false } });
    });
});

describe("creating a personal API key and approving a device", () => {
    it.each(["key", "device"])("takes a recent sign-in, or the password (%s)", async (what) => {
        const w = await world();
        const act = what === "key" ? w.createKey : w.approve;
        const { user, tokens } = await w.member("me@corp.com");
        expect((await act(tokens.accessToken)).status).toBeLessThan(300);
        w.age(user.uid, 11);
        const refused = await act(tokens.accessToken);
        expect(refused.json.error).toMatchObject(NEEDS_PASSWORD);
        expect(refused.json.error.message).toMatch(/current password.*sign in again/i);
        expect((await act(tokens.accessToken, { password: "Wrong-Passw0rd" })).json.error.code).toBe("INVALID_CREDENTIALS");
        expect((await act(tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBeLessThan(300);

        const social = await w.google();
        expect((await act(social.tokens.accessToken)).status).toBeLessThan(300);
        w.age(social.user.uid, 11);
        expect((await act(social.tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
    });

    it.each(["key", "device"])("needs the second factor where there is one (%s)", async (what) => {
        const w = await world();
        const act = what === "key" ? w.createKey : w.approve;
        const { user, tokens } = await w.member("me@corp.com");
        await w.withFactor(user.uid);
        expect((await act(tokens.accessToken, { password: MEMBER_PASSWORD })).json.error.code).toBe("AAL2_REQUIRED");
        expect(w.minted).toEqual([]);
        expect((await act(await generateAccessToken(user.uid, [], "aal2"), { password: MEMBER_PASSWORD })).status).toBeLessThan(300);
    });

    it("lets a terminal just approved create a key, and approve no other terminal", async () => {
        const w = await world();
        const { user, tokens } = await w.google();
        const { deviceCode } = await w.approve(tokens.accessToken);
        const device = (await w.call("POST", "/auth/device/token", { deviceCode })).json;
        expect(device.user.uid).toBe(user.uid);
        expect((await w.createKey(device.tokens.accessToken)).status).toBe(201);
        expect((await w.approve(device.tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
    });
});

describe("guessing the password through these doors", () => {
    it("spends the attempts of /change-password, and leaves an act without a password alone", async () => {
        const w = await world();
        const { tokens } = await w.member("me@corp.com");
        const guess = { password: "Wrong-Passw0rd" };
        for (let round = 0; round < 2; round++) {
            for (const attempt of [
                w.enroll(tokens.accessToken, guess),
                w.start(tokens.accessToken, guess),
                w.createKey(tokens.accessToken, guess),
                w.approve(tokens.accessToken, guess),
                w.call("POST", "/auth/change-password", { oldPassword: "Wrong-Passw0rd", newPassword: "N3w-Passw0rd!" }, tokens.accessToken)
            ]) expect((await attempt).status).toBe(401);
        }
        expect((await w.enroll(tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBe(429);
        expect((await w.createKey(tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBe(429);
        expect((await w.createKey(tokens.accessToken)).status).toBe(201);
    });
});
