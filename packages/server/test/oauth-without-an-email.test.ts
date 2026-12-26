/**
 * An account is found and made by its address. A provider identity that comes
 * without one makes no account: it made one with the email "", and the next
 * such identity was then matched to that same account.
 */
import { describe, it, expect, beforeAll, beforeEach, jest } from "@jest/globals";
import type { OAuthProviderProfile } from "../src/auth/interfaces";
import { createGoogleProvider } from "../src/auth/google-oauth";
import { configureJwt } from "../src/auth/jwt";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

/** What Google's library read out of the ID token it checked. */
let claims: Record<string, unknown>;
jest.mock("google-auth-library/build/src/index.js", () => ({
    OAuth2Client: class {
        async verifyIdToken() { return { getPayload: () => claims }; }
    }
}));

beforeAll(() => configureJwt({ secret: "oauth-without-an-email-secret-32-characters", accessExpiresIn: "1h" }));
beforeEach(() => {
    claims = { sub: "google-1", name: "No Mail" };
    const exchange: typeof fetch = async () => new Response(JSON.stringify({ id_token: "t" }), { status: 200 });
    global.fetch = jest.fn(exchange);
});

const CODE = { code: "c", redirectUri: "https://app.test/cb" };

describe("a Google ID token without an email", () => {
    it.each([
        ["an ID token", { idToken: "t" }],
        ["a code exchange", CODE]
    ])("from %s signs nobody in and makes no account", async (_path, body) => {
        const w = await identityWorld({ oauthProviders: [createGoogleProvider({ clientId: "app", clientSecret: "s" })] });
        const accounts = w.store.users.size;
        const res = await w.call("POST", "/auth/google", body);
        expect(res.status).toBe(401);
        expect(res.json.error.code).toBe("OAUTH_ERROR");
        expect(w.store.users.size).toBe(accounts);

        claims = { ...claims, email: "with@corp.com", email_verified: true };
        expect((await w.call("POST", "/auth/google", body)).status).toBe(200);
    });
});

describe("an app's own provider without an email", () => {
    async function world(profile: Partial<OAuthProviderProfile>) {
        const answer = { providerId: "acme-1", email: "", emailVerified: true, ...profile };
        const w = await identityWorld({
            allowAnonymous: true,
            oauthProviders: [{ id: "acme", schema: oauthCodeFlowSchema(), verify: async () => ({ ...answer }) }]
        });
        return { w, answer };
    }

    it.each([["", "none"], ["   ", "blank"]])("%j (%s) makes no account", async (email) => {
        const { w } = await world({ email });
        const accounts = w.store.users.size;
        const res = await w.call("POST", "/auth/acme", CODE);
        expect(res.status).toBe(401);
        expect(res.json.error.code).toBe("OAUTH_ERROR");
        expect(w.store.users.size).toBe(accounts);
    });

    it("still signs in the account the identity is linked to", async () => {
        const { w, answer } = await world({ email: "me@corp.com" });
        const first = await w.call("POST", "/auth/acme", CODE);
        answer.email = "";
        const again = await w.call("POST", "/auth/acme", CODE);
        expect(again.status).toBe(200);
        expect(again.json.user).toMatchObject({ uid: first.json.user.uid, email: "me@corp.com" });
    });

    it("leaves a guest that links it the address it has", async () => {
        const { w } = await world({});
        const guest = await w.call("POST", "/auth/anonymous");
        const linked = await w.call("POST", "/auth/link/acme", CODE, guest.json.tokens.accessToken);
        expect(linked.status).toBe(200);
        expect((await w.store.repo().getUserById(guest.json.user.uid))?.email).toBe(guest.json.user.email);
    });
});
