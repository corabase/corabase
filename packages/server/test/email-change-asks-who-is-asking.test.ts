/**
 * Asking for another email address takes more than a session.
 *
 * Whoever held a stolen one asked for a move to their own inbox, followed the
 * link there and reset the password: the account was theirs, and the owner's
 * provider sign-in was detached on the way. The change is now asked for with
 * the current password, or, on an account without one, within ten minutes of a
 * sign-in.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import type { OAuthProvider } from "../src/auth/interfaces";
import { configureJwt, generateAccessToken } from "../src/auth/jwt";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { identityWorld, MEMBER_PASSWORD, type IdentityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "email-change-asks-secret-at-least-32-chars", accessExpiresIn: "1h" }));

const MINUTE = 60_000;
const google: OAuthProvider<{ code: string }> = {
    id: "google",
    schema: oauthCodeFlowSchema(),
    verify: async () => ({ providerId: "g-1", email: "person@corp.com", emailVerified: true })
};
const signInWithGoogle = async (w: IdentityWorld) =>
    (await w.call("POST", "/auth/google", { code: "c", redirectUri: "https://app.test/cb" })).json;
const ask = (w: IdentityWorld, token: string, body: Record<string, unknown> = {}) =>
    w.call("POST", "/auth/change-email", { newEmail: "new@corp.com", ...body }, token);
/** Move every sign-in of the account into the past, as time does. */
const age = (w: IdentityWorld, uid: string, minutes: number) => {
    for (const row of w.store.refreshTokens) {
        if (row.uid === uid) row.sessionStartedAt = new Date(Date.now() - minutes * MINUTE);
    }
};
const NEEDS_PASSWORD = { code: "REAUTHENTICATION_REQUIRED", details: { needs: "password" } };
const NEEDS_SIGN_IN = { code: "REAUTHENTICATION_REQUIRED", details: { needs: "recent_sign_in" } };

describe("asking to change the email of an account with a password", () => {
    it("needs it, however recent the sign-in, and tells an app that does not send it", async () => {
        const w = await identityWorld();
        const { user, tokens } = await w.member("me@corp.com");

        const refused = await ask(w, tokens.accessToken);
        expect(refused.status).toBe(403);
        expect(refused.json.error).toMatchObject(NEEDS_PASSWORD);
        expect(refused.json.error.message).toMatch(/current password.*needs an update/);
        expect(w.store.pendingEmailChanges.size).toBe(0);
        expect(w.mails.filter(mail => mail.to === "new@corp.com")).toEqual([]);

        expect((await ask(w, tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBe(200);
        expect(w.store.pendingEmailChanges.get(user.uid)?.email).toBe("new@corp.com");
    });

    it("refuses a wrong one, before saying anything about the address", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        const refused = await ask(w, tokens.accessToken, { password: "Wrong-Passw0rd", newEmail: "admin@corp.com" });
        expect(refused.status).toBe(401);
        expect(refused.json.error.code).toBe("INVALID_CREDENTIALS");
        expect((await ask(w, tokens.accessToken, { newEmail: "admin@corp.com" })).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await ask(w, tokens.accessToken, { password: MEMBER_PASSWORD, newEmail: "admin@corp.com" })).json.error.code).toBe("EMAIL_EXISTS");
    });

    it("counts a guess as an attempt on /change-password, and the other way round", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        for (let guess = 0; guess < 5; guess++) {
            expect((await ask(w, tokens.accessToken, { password: `Wrong-${guess}` })).status).toBe(401);
            const other = await w.call("POST", "/auth/change-password", { oldPassword: `Wrong-${guess}`, newPassword: "N3w-Passw0rd!" }, tokens.accessToken);
            expect(other.status).toBe(401);
        }
        expect((await ask(w, tokens.accessToken, { password: MEMBER_PASSWORD })).status).toBe(429);
        expect((await w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: "N3w-Passw0rd!" }, tokens.accessToken)).status).toBe(429);
    });

    it("needs the second factor first where there is one, and the password all the same", async () => {
        const w = await identityWorld();
        const { user, tokens } = await w.member("me@corp.com");
        const repo = w.store.repo();
        await repo.verifyMfaFactor((await repo.createMfaFactor(user.uid, "totp", "secret")).id);
        expect((await ask(w, tokens.accessToken, { password: MEMBER_PASSWORD })).json.error.code).toBe("AAL2_REQUIRED");

        const aal2 = await generateAccessToken(user.uid, [], "aal2");
        expect((await ask(w, aal2)).json.error).toMatchObject(NEEDS_PASSWORD);
        expect((await ask(w, aal2, { password: MEMBER_PASSWORD })).status).toBe(200);
    });
});

describe("asking to change the email of an account without a password", () => {
    it("takes a sign-in of the last ten minutes, and refuses an older one", async () => {
        const w = await identityWorld({ oauthProviders: [google] });
        const { user, tokens } = await signInWithGoogle(w);
        age(w, user.uid, 9);
        expect((await ask(w, tokens.accessToken)).status).toBe(200);
        age(w, user.uid, 11);
        const refused = await ask(w, tokens.accessToken);
        expect(refused.status).toBe(403);
        expect(refused.json.error).toMatchObject(NEEDS_SIGN_IN);

        const again = await signInWithGoogle(w);
        expect((await ask(w, again.tokens.accessToken)).status).toBe(200);
        // The new sign-in is not the old session's.
        expect((await ask(w, tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
    });

    it("counts from the sign-in, not from a refresh", async () => {
        const w = await identityWorld({ oauthProviders: [google] });
        const { user, tokens } = await signInWithGoogle(w);
        age(w, user.uid, 11);
        const refreshed = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(refreshed.status).toBe(200);
        expect((await ask(w, refreshed.json.tokens.accessToken)).json.error).toMatchObject(NEEDS_SIGN_IN);
    });

    it("takes no password for one it does not have", async () => {
        const w = await identityWorld({ oauthProviders: [google] });
        const { user, tokens } = await signInWithGoogle(w);
        age(w, user.uid, 11);
        expect((await ask(w, tokens.accessToken, { password: "anything" })).json.error).toMatchObject(NEEDS_SIGN_IN);
    });

    it("takes no device sign-in: approving one proves only that a session was there", async () => {
        const w = await identityWorld({ oauthProviders: [google] });
        const { user } = await signInWithGoogle(w);
        await w.store.repo().createRefreshToken(user.uid, "device-token", new Date(Date.now() + 60 * MINUTE), "", "", { id: "device-session", startedAt: new Date(), method: "device" });
        const device = await generateAccessToken(user.uid, [], "aal1", undefined, false, "device-session");
        expect((await ask(w, device)).json.error).toMatchObject(NEEDS_SIGN_IN);
    });

    it("refuses a token that names no session, whose sign-in nobody can date", async () => {
        const w = await identityWorld({ oauthProviders: [google] });
        const { user } = await signInWithGoogle(w);
        expect((await ask(w, await generateAccessToken(user.uid, []))).json.error).toMatchObject(NEEDS_SIGN_IN);
    });
});
