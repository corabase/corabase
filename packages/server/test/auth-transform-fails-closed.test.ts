/**
 * `transformAuthResponse` is where an app strips or replaces what a sign-in
 * answers. When it throws, or returns something that is no auth answer, the
 * request is refused: the answer it did not get to change is never served,
 * and the session behind it is ended, since nobody holds its tokens. A
 * refresh leaves the session as it was, so the next try succeeds.
 */
import { describe, it, expect, beforeAll, beforeEach, jest } from "@jest/globals";
import type { AuthHooks } from "../src/auth/auth-hooks";
import { ApiError } from "../src/api/errors";
import { hashToken } from "../src/auth/admin-user-ops";
import { configureJwt } from "../src/auth/jwt";
import { otpTokenMaterial } from "../src/auth/otp-routes";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { logger } from "../src/utils/logger";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "auth-transform-fails-closed-secret-32-chars", accessExpiresIn: "1h" }));
beforeEach(() => { jest.clearAllMocks(); });

/** What the hook does with the parsed answer `value`; `undefined` for none. */
type Behaviour = { throws: unknown } | { returns: string | undefined } | "works";

async function world(cookieAuth = false) {
    const state: { now: Behaviour } = { now: "works" };
    const authHooks: AuthHooks = {
        hashPassword: async (password: string) => `hashed:${password}`,
        verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`,
        transformAuthResponse: async (response) => {
            if (state.now === "works") return response;
            if ("throws" in state.now) throw state.now.throws;
            return state.now.returns === undefined ? undefined : JSON.parse(state.now.returns);
        }
    };
    const w = await identityWorld({
        authHooks,
        allowAnonymous: true,
        enableMagicLink: true,
        enableEmailOtp: true,
        ...(cookieAuth ? { cookieAuth: {} } : {}),
        oauthProviders: [{
            id: "acme",
            schema: oauthCodeFlowSchema(),
            verify: async () => ({ providerId: "acme-1", email: "guest@corp.com", emailVerified: true })
        }]
    });
    return { w, state };
}

const down: Behaviour = { throws: new Error("bridge at 10.0.0.7 is down") };
const CODE = { code: "c", redirectUri: "https://app.test/cb" };

type World = Awaited<ReturnType<typeof world>>["w"];

/** Each door that signs somebody in: what it needs first, then the request itself. */
const DOORS: Record<string, (w: World) => Promise<() => ReturnType<World["call"]>>> = {
    register: async w => () => w.call("POST", "/auth/register", { email: "new@corp.com", password: MEMBER_PASSWORD }),
    login: async w => {
        await w.member("me@corp.com");
        return () => w.call("POST", "/auth/login", { email: "me@corp.com", password: MEMBER_PASSWORD });
    },
    "a provider": async w => () => w.call("POST", "/auth/acme", CODE),
    anonymous: async w => () => w.call("POST", "/auth/anonymous"),
    "a password change": async w => {
        const { tokens } = await w.member("me@corp.com");
        return () => w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: "N3w-Passw0rd!" }, tokens.accessToken);
    },
    "a guest linking a provider": async w => {
        const guest = await w.call("POST", "/auth/anonymous");
        return () => w.call("POST", "/auth/link/acme", CODE, guest.json.tokens.accessToken);
    }
};

describe("transformAuthResponse fails closed", () => {
    it.each(Object.keys(DOORS))("%s: a throw serves no tokens and leaves no new session", async (door) => {
        const { w, state } = await world();
        const knock = await DOORS[door](w);
        const before = new Set(w.store.refreshTokens.map(row => row.tokenHash));
        state.now = down;
        const res = await knock();
        expect(res.status).toBe(500);
        expect(res.json.error.code).toBe("INTERNAL_ERROR");
        expect(res.json).not.toHaveProperty("tokens");
        expect(JSON.stringify(res.json)).not.toContain("10.0.0.7");
        expect(w.store.refreshTokens.filter(row => !before.has(row.tokenHash))).toEqual([]);
        expect(logger.error).toHaveBeenCalledWith(
            "[AuthHooks] transformAuthResponse error",
            expect.objectContaining({ error: "bridge at 10.0.0.7 is down" })
        );
    });

    it.each([
        ["nothing", undefined],
        ["null", "null"],
        ["a string", "\"ok\""],
        ["a list", "[]"],
        ["an empty object", "{}"],
        ["no tokens", "{\"user\":{\"uid\":\"u\"},\"tokens\":null}"],
        ["tokens without an access token", "{\"tokens\":{}}"],
        ["an access token that is no text", "{\"tokens\":{\"accessToken\":{}}}"]
    ])("a hook that returns %s refuses the sign-in", async (_what, returns) => {
        const { w, state } = await world();
        state.now = { returns };
        const res = await w.call("POST", "/auth/register", { email: "new@corp.com", password: MEMBER_PASSWORD });
        expect(res.status).toBe(500);
        expect(res.json.error.code).toBe("INTERNAL_ERROR");
        expect(w.store.refreshTokens).toEqual([]);
    });

    it.each([
        ["magic-link", "link-token", { token: "link-token" }, "The link has been used, but this device could not be signed in. Ask for a new link."],
        ["otp", otpTokenMaterial("me@corp.com", "123456"), { email: "me@corp.com", code: "123456" }, "The code has been used, but this device could not be signed in. Ask for a new code."]
    ])("%s: what was mailed is spent, and the refusal says so", async (door, material, body, message) => {
        const { w, state } = await world();
        const { user } = await w.member("me@corp.com");
        await w.repository.createMagicLinkToken(user.uid, hashToken(material), new Date(Date.now() + 60_000));
        state.now = down;
        const res = await w.call("POST", `/auth/${door}/verify`, body);
        expect(res.status).toBe(500);
        expect(res.json.error.message).toBe(message);

        state.now = "works";
        expect((await w.call("POST", `/auth/${door}/verify`, body)).status).toBe(400);
    });

    it("answers with the status of an ApiError the hook throws", async () => {
        const { w, state } = await world();
        state.now = { throws: ApiError.forbidden("Not from this office", "OFFICE_ONLY") };
        const res = await w.call("POST", "/auth/register", { email: "new@corp.com", password: MEMBER_PASSWORD });
        expect(res.status).toBe(403);
        expect(res.json.error).toMatchObject({ code: "OFFICE_ONLY", message: "Not from this office" });
        expect(w.store.refreshTokens).toEqual([]);
    });

    it("a password change says that the password did change", async () => {
        const { w, state } = await world();
        const { tokens } = await w.member("me@corp.com");
        state.now = down;
        const res = await w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: "N3w-Passw0rd!" }, tokens.accessToken);
        expect(res.status).toBe(500);
        expect(res.json.error.message).toBe("The password has been changed, but this device could not be signed in again. Sign in with the new password.");

        state.now = "works";
        expect((await w.call("POST", "/auth/login", { email: "me@corp.com", password: "N3w-Passw0rd!" })).status).toBe(200);
    });

    it("a followed confirmation link says that the address is confirmed", async () => {
        const { w, state } = await world();
        await w.call("POST", "/auth/register", { email: "new@corp.com", password: MEMBER_PASSWORD });
        const token = await w.linkTo("new@corp.com", "verify-email");
        state.now = down;
        const res = await w.call("POST", "/auth/verify-email", { token, password: MEMBER_PASSWORD });
        expect(res.status).toBe(500);
        expect(res.json.error.message).toBe("The address has been confirmed, but this device could not be signed in. Sign in with your password.");
    });

    it("another library's 401 is not taken for the answer", async () => {
        const { w, state } = await world();
        const { tokens } = await w.member("me@corp.com");
        state.now = { throws: Object.assign(new Error("bad bridge key"), { status: 401, statusCode: 401, code: "UNAUTHORIZED" }) };
        // A 401 to a refresh signs the person out in every client.
        const res = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(res.status).toBe(500);
    });

    it("a refresh that fails leaves the presented token good, however late the next try", async () => {
        const { w, state } = await world();
        const { tokens } = await w.member("me@corp.com");
        state.now = down;
        const refused = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(refused.status).toBe(500);
        expect(refused.json).not.toHaveProperty("tokens");
        expect(w.store.refreshTokens).toHaveLength(1);
        expect(w.store.refreshTokens[0].rotatedAt ?? null).toBeNull();

        state.now = "works";
        const renewed = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(renewed.status).toBe(200);
        expect(renewed.json.tokens.refreshToken).toBeTruthy();
    });

    it("sets no refresh cookie", async () => {
        const { w, state } = await world(true);
        state.now = down;
        const res = await w.app.request("/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "new@corp.com", password: MEMBER_PASSWORD })
        });
        expect(res.status).toBe(500);
        expect(res.headers.get("set-cookie")).toBeNull();
    });
});
