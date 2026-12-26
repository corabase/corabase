/**
 * `transformAuthResponse` sees every answer that carries a session. Two
 * skipped it: changing a password, which signs this device back in, and a
 * guest linking a provider, which signs them in as an account. An app that
 * adds another system's token there lost it at both.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import type { TransformAuthResponseContext } from "@corabase/types";
import type { AuthHooks } from "../src/auth/auth-hooks";
import { configureJwt } from "../src/auth/jwt";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "every-session-is-transformed-secret-32-ch", accessExpiresIn: "1h" }));

async function world() {
    const seen: TransformAuthResponseContext["method"][] = [];
    const authHooks: AuthHooks = {
        hashPassword: async (password: string) => `hashed:${password}`,
        verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`,
        transformAuthResponse: async (response, { method }) => {
            seen.push(method);
            return { ...response, tokens: { ...response.tokens, otherSystem: `for-${response.user?.uid}` } };
        }
    };
    const w = await identityWorld({
        authHooks,
        allowAnonymous: true,
        oauthProviders: [{
            id: "acme",
            schema: oauthCodeFlowSchema(),
            verify: async () => ({ providerId: "acme-1", email: "guest@corp.com", emailVerified: true })
        }]
    });
    return { w, seen };
}

describe("transformAuthResponse", () => {
    it("runs on the session a password change opens", async () => {
        const { w, seen } = await world();
        const { user, tokens } = await w.member("me@corp.com");
        seen.length = 0;
        const changed = await w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: "N3w-Passw0rd!" }, tokens.accessToken);
        expect(changed.status).toBe(200);
        expect(changed.json).toMatchObject({ success: true, tokens: { otherSystem: `for-${user.uid}` } });
        expect(seen).toEqual(["login"]);
    });

    it("runs on the session a guest gets by linking a provider", async () => {
        const { w, seen } = await world();
        const guest = await w.call("POST", "/auth/anonymous");
        seen.length = 0;
        const linked = await w.call("POST", "/auth/link/acme", { code: "c", redirectUri: "https://app.test/cb" }, guest.json.tokens.accessToken);
        expect(linked.status).toBe(200);
        expect(linked.json).toMatchObject({ success: true, provider: "acme", tokens: { otherSystem: `for-${guest.json.user.uid}` } });
        expect(seen).toEqual(["oauth"]);
    });
});
