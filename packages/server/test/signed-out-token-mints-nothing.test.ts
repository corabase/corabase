/**
 * An access token whose own sign-in was ended buys nothing new.
 *
 * Signing one device out revokes that sign-in, not the account, so only the
 * token's `sid` says it is over. Two doors dropped it before asking: the MFA
 * challenge pair, which mints a session of its own from the answer, and the
 * consent that connects an application to `/mcp`, which mints a grant.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { base32Decode, generateTotp } from "../src/auth/mfa";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";
import { authorize, buildApp, JWT_SECRET } from "./helpers/mcp-harness";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" }));

describe("a signed-out access token", () => {
    it.each([["still signed in", false, 200], ["signed out", true, 401]] as const)("on the MFA challenge pair, %s", async (_name, signedOut, expected) => {
        const w = await identityWorld();
        const member = await w.member("mfa@corp.com");
        const token = member.tokens.accessToken;
        const enrolled = await w.call("POST", "/auth/mfa/enroll", { password: MEMBER_PASSWORD }, token);
        const factorId = enrolled.json.factor.id;
        const secret = base32Decode(enrolled.json.totp.secret);
        expect((await w.call("POST", "/auth/mfa/verify", { factorId, code: generateTotp(secret) }, token)).status).toBe(200);
        // The next code, without waiting thirty seconds for it.
        w.store.factors[0].lastUsedCounter = null;
        const challenge = await w.call("POST", "/auth/mfa/challenge", { factorId }, token);

        if (signedOut) await w.call("POST", "/auth/logout", { refreshToken: member.tokens.refreshToken });

        const reopened = await w.call("POST", "/auth/mfa/challenge", { factorId }, token);
        expect(reopened.status).toBe(expected);
        const verified = await w.call("POST", "/auth/mfa/challenge/verify", { challengeId: challenge.json.challengeId, code: generateTotp(secret) }, token);
        expect(verified.status).toBe(expected);
        expect(Boolean(verified.json.tokens)).toBe(!signedOut);
    });

    it.each([["still signed in", false], ["signed out", true]] as const)("at the MCP consent, %s", async (_name, signedOut) => {
        const w = await identityWorld();
        const member = await w.member("mcp@corp.com");
        const { app } = buildApp({ identity: { currentRoles: async () => ["editor"], revocation: w.store.repo() } });
        if (signedOut) await w.call("POST", "/auth/logout", { refreshToken: member.tokens.refreshToken });

        const { decision, code } = await authorize(app, { sessionToken: member.tokens.accessToken });
        expect(new URL(String(decision.headers.get("location"))).searchParams.get("error")).toBe(signedOut ? "access_denied" : null);
        expect(Boolean(code)).toBe(!signedOut);
    });
});
