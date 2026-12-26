/**
 * With `requireEmailVerification`, a guest becomes an account when the link is
 * followed, as a registration does.
 *
 * Registering answered the same for any address, and mailed a link before it
 * signed anyone in. Upgrading a guest did neither: it answered `EMAIL_EXISTS`
 * for an address with an account, so a guest session asked about any address
 * one by one, and it made a signed-in account for an address nobody had proven.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import type { OAuthProvider } from "../src/auth/interfaces";
import { ApiError } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";
import { patiently } from "./helpers/patiently";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "guest-upgrade-confirms-secret-32-characters", accessExpiresIn: "1h" }));

const PASSWORD = "Gu3st-Passw0rd";

async function world(overrides: Parameters<typeof identityWorld>[0] = {}) {
    const vouches = { verified: true };
    const google: OAuthProvider<{ code: string }> = {
        id: "google",
        schema: oauthCodeFlowSchema(),
        verify: async () => ({ providerId: "g-1", email: "google@corp.com", emailVerified: vouches.verified })
    };
    const w = await identityWorld({ requireEmailVerification: true, allowAnonymous: true, oauthProviders: [google], limiters: createAuthLimiters(), ...overrides });
    const guest = async () => {
        const { json } = await w.call("POST", "/auth/anonymous");
        return { uid: json.user.uid, token: json.tokens.accessToken, refreshToken: json.tokens.refreshToken };
    };
    const upgrade = (token: string, email = "person@corp.com", password = PASSWORD) =>
        w.call("POST", "/auth/anonymous/link", { email, password }, token);
    const follow = async (link: string | undefined, body: Record<string, unknown> = {}, token?: string) =>
        w.call("POST", "/auth/verify-email", { token: link, ...body }, token);
    const login = (email: string, password = PASSWORD) => w.call("POST", "/auth/login", { email, password });
    const linkGoogle = (token: string) => w.call("POST", "/auth/link/google", { code: "c", redirectUri: "https://app.test/cb" }, token);
    const me = async (token: string) => (await w.call("GET", "/auth/me", undefined, token)).json.user;
    return { ...w, vouches, guest, upgrade, follow, login, linkGoogle, me };
}

describe("upgrading a guest when the address has to be confirmed first", () => {
    it("answers as registering does, and leaves the guest a guest", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        const before = w.store.users.get(uid)?.email;

        const asked = await w.upgrade(token);

        const registered = await w.call("POST", "/auth/register", { email: "other@corp.com", password: PASSWORD });
        expect(asked).toEqual(registered);
        expect(asked.json).toMatchObject({ confirmationRequired: true });
        expect(w.store.users.get(uid)).toMatchObject({ isAnonymous: true, email: before, emailVerified: false });
        expect(await w.me(token)).toMatchObject({ uid, isAnonymous: true, pendingEmail: "person@corp.com" });
        expect((await w.login("person@corp.com")).status).toBe(401);
    });

    it("becomes the account when the link is followed from the guest's own session, with a session that says so", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token);

        const followed = await w.follow(await w.linkTo("person@corp.com", "verify-email"), {}, token);

        expect(followed.status).toBe(200);
        expect(followed.json).toMatchObject({ passwordRemoved: false, user: { uid, email: "person@corp.com", emailVerified: true, isAnonymous: false } });
        expect(await w.me(followed.json.tokens.accessToken)).toMatchObject({ uid, isAnonymous: false, pendingEmail: null });
        expect((await w.login("person@corp.com")).json.user.uid).toBe(uid);
    });

    it("becomes the account on another device with the password, which signs in there and out of the guest's", async () => {
        const w = await world();
        const { uid, token, refreshToken } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");

        const asked = await w.follow(link);
        expect(asked.json.error).toMatchObject({ code: "PROOF_REQUIRED", details: { password: true } });
        expect((await w.follow(link, { password: "Wrong-Passw0rd" })).json.error.code).toBe("INVALID_CREDENTIALS");
        expect(w.store.users.get(uid)?.isAnonymous).toBe(true);

        const followed = await w.follow(link, { password: PASSWORD });
        expect(followed.json.user).toMatchObject({ uid, email: "person@corp.com", isAnonymous: false });
        expect((await w.call("POST", "/auth/refresh", { refreshToken })).status).toBe(401);
        expect((await w.follow(link, { password: PASSWORD })).json.error.code).toBe("INVALID_TOKEN");
    });

    it("keeps no password the person following the link does not know", async () => {
        const w = await world();
        const { uid, token, refreshToken } = await w.guest();
        await w.upgrade(token, "victim@corp.com");

        const followed = await w.follow(await w.linkTo("victim@corp.com", "verify-email"), { removeUnproven: true });

        expect(followed.json).toMatchObject({ success: true, passwordRemoved: true });
        expect(w.store.users.get(uid)).toMatchObject({ email: "victim@corp.com", isAnonymous: false, passwordHash: null });
        expect((await w.login("victim@corp.com")).status).toBe(401);
        expect((await w.call("POST", "/auth/refresh", { refreshToken })).status).toBe(401);
    });

    it("works from the link alone too (GET), as an older screen follows it", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");
        expect((await w.call("GET", `/auth/verify-email?token=${link}`, undefined, token)).status).toBe(200);
        expect(w.store.users.get(uid)).toMatchObject({ email: "person@corp.com", isAnonymous: false, passwordHash: `hashed:${PASSWORD}` });
    });

    it("still works after the guest signed out, for whoever knows the password", async () => {
        const w = await world();
        const { uid, token, refreshToken } = await w.guest();
        await w.upgrade(token);
        await w.call("POST", "/auth/logout", { refreshToken }, token);
        const followed = await w.follow(await w.linkTo("person@corp.com", "verify-email"), { password: PASSWORD });
        expect(followed.json.user).toMatchObject({ uid, isAnonymous: false });
    });
});

describe("upgrading a guest to an address that has an account", () => {
    it.each([["confirmed", true], ["never confirmed", false]])("answers and shows the same when it is %s", async (_name, verified) => {
        const w = await world();
        const { id } = await w.store.repo().createUser({ email: "taken@corp.com", passwordHash: "hashed:theirs", emailVerified: verified });
        const { uid, token } = await w.guest();
        const free = await w.guest();

        const asked = await w.upgrade(token, "taken@corp.com");

        expect(asked).toEqual(await w.upgrade(free.token, "free@corp.com"));
        expect(Object.keys(await w.me(token))).toEqual(Object.keys(await w.me(free.token)));
        expect((await w.me(token)).pendingEmail).toBe("taken@corp.com");
        expect(w.store.users.get(uid)?.isAnonymous).toBe(true);
        // Theirs is untouched. One that never confirmed gets its own link again.
        const link = verified ? undefined : await w.linkTo("taken@corp.com", "verify-email");
        await new Promise(resolve => setTimeout(resolve, 20));
        await patiently(() => expect(w.mails.filter(mail => mail.to === "taken@corp.com")).toHaveLength(verified ? 0 : 1));
        expect(w.store.users.get(id)?.passwordHash).toBe("hashed:theirs");
        if (link) expect((await w.follow(link, { password: PASSWORD })).json.error.code).toBe("INVALID_CREDENTIALS");
    });

    it("is refused by the hook alike whether or not the address is taken", async () => {
        const w = await world({
            authHooks: {
                hashPassword: async (password: string) => `hashed:${password}`,
                beforeUserCreate: async (data) => {
                    if (!data.isAnonymous && !data.email.endsWith("@corp.com")) throw ApiError.forbidden("Company addresses only", "SIGNUP_REFUSED");
                    return data;
                }
            }
        });
        await w.store.repo().createUser({ email: "taken@evil.com" });
        const { token } = await w.guest();
        expect((await w.upgrade(token, "taken@evil.com")).json.error.code).toBe("SIGNUP_REFUSED");
        expect((await w.upgrade(token, "free@evil.com")).json.error.code).toBe("SIGNUP_REFUSED");
    });

    it("gives the guest no role the hook gives the address, which nobody has proven", async () => {
        const w = await world({
            authHooks: {
                hashPassword: async (password: string) => `hashed:${password}`,
                beforeUserCreate: async data => data.email.endsWith("@corp.com") ? { ...data, metadata: { roles: ["staff"], team: "a" } } : data
            }
        });
        const { uid, token } = await w.guest();
        await w.upgrade(token, "boss@corp.com");
        expect((await w.me(token)).roles).toEqual([]);
        expect(w.store.users.get(uid)?.metadata).toEqual({ team: "a" });
    });

    it("moves nothing when the address was taken while the link waited", async () => {
        const w = await world();
        const { uid, token, refreshToken } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");
        await w.store.repo().createUser({ email: "person@corp.com" });

        expect((await w.follow(link, { password: PASSWORD })).json.error.code).toBe("EMAIL_EXISTS");

        expect(w.store.users.get(uid)?.isAnonymous).toBe(true);
        expect((await w.call("POST", "/auth/refresh", { refreshToken })).status).toBe(200);
    });
});

describe("a guest upgrade that is replaced, late or abandoned", () => {
    it("refuses a link older than a day, and the guest can ask again", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");
        const pending = w.store.pendingEmailChanges.get(uid);
        if (!pending) throw new Error("no pending upgrade");
        pending.sentAt = new Date(Date.now() - 25 * 60 * 60 * 1000);

        expect((await w.follow(link, { password: PASSWORD })).json.error.code).toBe("INVALID_TOKEN");
        w.mails.length = 0;
        await w.upgrade(token);
        expect((await w.follow(await w.linkTo("person@corp.com", "verify-email"), {}, token)).status).toBe(200);
    });

    it("keeps the last of two, with its own password", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token, "first@corp.com", "F1rst-Passw0rd");
        const first = await w.linkTo("first@corp.com", "verify-email");
        await w.upgrade(token, "second@corp.com", "S3cond-Passw0rd");

        expect((await w.follow(first, { password: "F1rst-Passw0rd" })).json.error.code).toBe("INVALID_TOKEN");
        expect((await w.follow(await w.linkTo("second@corp.com", "verify-email"), { password: "S3cond-Passw0rd" })).json.user).toMatchObject({ uid, email: "second@corp.com" });
    });

    it("lets one of two guests asking for the same address have it", async () => {
        const w = await world();
        const a = await w.guest();
        const b = await w.guest();
        await w.upgrade(a.token);
        const linkA = await w.linkTo("person@corp.com", "verify-email");
        w.mails.length = 0;
        await w.upgrade(b.token);
        const linkB = await w.linkTo("person@corp.com", "verify-email");

        expect((await w.follow(linkB, {}, b.token)).json.user.uid).toBe(b.uid);
        expect((await w.follow(linkA, {}, a.token)).json.error.code).toBe("EMAIL_EXISTS");
        expect(w.store.users.get(a.uid)?.isAnonymous).toBe(true);
    });

    it("is not confirmed by the address-change link's route", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");
        expect((await w.call("POST", "/auth/confirm-email-change", { token: link })).json.error.code).toBe("INVALID_TOKEN");
        expect(w.store.users.get(uid)?.isAnonymous).toBe(true);
    });
});

describe("linking a provider to a guest whose upgrade waits", () => {
    it("makes the account at once, with the address the provider vouches for, and the old link moves nothing", async () => {
        const w = await world();
        const { uid, token } = await w.guest();
        await w.upgrade(token);
        const link = await w.linkTo("person@corp.com", "verify-email");

        const linked = await w.linkGoogle(token);

        expect(linked.json.user).toMatchObject({ uid, email: "google@corp.com", emailVerified: true, isAnonymous: false });
        expect((await w.follow(link, { password: PASSWORD })).json.error.code).toBe("INVALID_TOKEN");
        expect((await w.call("POST", "/auth/confirm-email-change", { token: link })).json.error.code).toBe("INVALID_TOKEN");
        expect(w.store.users.get(uid)?.email).toBe("google@corp.com");
    });

    it("claims no address the provider does not vouch for", async () => {
        const w = await world();
        w.vouches.verified = false;
        await w.store.repo().createUser({ email: "google@corp.com" });
        const { uid, token } = await w.guest();
        const linked = await w.linkGoogle(token);
        expect(linked.json.user).toMatchObject({ uid, isAnonymous: false, emailVerified: false });
        expect(w.store.users.get(uid)?.email).toMatch(/@anonymous\.local$/);
    });
});

describe("without requireEmailVerification", () => {
    it("upgrades at once and says when the address is taken, as registering does", async () => {
        const w = await world({ requireEmailVerification: false });
        const member = await w.member("taken@corp.com");
        const { uid, token } = await w.guest();
        expect((await w.upgrade(token, member.user.email, MEMBER_PASSWORD)).json.error.code).toBe("EMAIL_EXISTS");
        expect((await w.upgrade(token)).json.user).toMatchObject({ uid, isAnonymous: false });
    });
});
