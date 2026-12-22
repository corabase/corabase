/**
 * A sign-in link or code waiting in an inbox ends with the sessions it would
 * have opened.
 *
 * Replacing the password, or signing out everywhere, is what somebody does who
 * believes another person was in: in the account, or in the mailbox. It ended
 * every session, voided the reset links and cancelled a change of address, and
 * left a magic link and an email code that had been asked for just before. Each
 * signed in afterwards, to a session dated after the sign-out, which nothing
 * then reached.
 */
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { identityWorld, MEMBER_PASSWORD, type IdentityWorld, type SignedIn } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "mailed-credentials-secret-at-least-32-chars", accessExpiresIn: "1h" }));

/** Its own in each test: mail to one address is limited for the process. */
let address = "";
let tests = 0;
beforeEach(() => {
    address = `owner-${++tests}@corp.com`;
});

const NEW_PASSWORD = "New-Passw0rd-2";

const ENDINGS: Record<string, (w: IdentityWorld, owner: SignedIn) => Promise<{ status: number }>> = {
    "a password reset": async (w) => {
        await w.call("POST", "/auth/forgot-password", { email: address });
        return w.call("POST", "/auth/reset-password", { token: await w.linkTo(address, "reset-password"), password: NEW_PASSWORD });
    },
    "a password change": (w, owner) =>
        w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: NEW_PASSWORD }, owner.tokens.accessToken),
    "signing out everywhere": (w, owner) => w.call("DELETE", "/auth/sessions", undefined, owner.tokens.accessToken),
    "a password set by an administrator": (w, owner) => w.asAdmin("PUT", `/admin/users/${owner.user.uid}`, { password: NEW_PASSWORD })
};

async function mailed(w: IdentityWorld, pattern: RegExp): Promise<string> {
    for (let waited = 0; waited < 1000; waited += 5) {
        const found = w.mails.filter(mail => mail.to === address).map(mail => pattern.exec(mail.text ?? "")?.[1]).find(Boolean);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`no mail matches ${pattern}`);
}

describe.each(Object.keys(ENDINGS))("after %s", (ending) => {
    it("the magic link in the inbox signs nobody in", async () => {
        const w = await identityWorld({ enableMagicLink: true });
        const owner = await w.member(address);
        await w.call("POST", "/auth/magic-link", { email: address });
        const token = await mailed(w, /auth\/magic-link\?token=([A-Za-z0-9_-]+)/);
        expect((await ENDINGS[ending](w, owner)).status).toBe(200);

        const res = await w.call("POST", "/auth/magic-link/verify", { token });
        expect([res.status, res.json.error?.code]).toEqual([400, "INVALID_TOKEN"]);
    });

    it("the code in the inbox signs nobody in", async () => {
        const w = await identityWorld({ enableEmailOtp: true });
        const owner = await w.member(address);
        await w.call("POST", "/auth/otp", { email: address });
        const code = await mailed(w, /\b(\d{6})\b/);
        expect((await ENDINGS[ending](w, owner)).status).toBe(200);

        const res = await w.call("POST", "/auth/otp/verify", { email: address, code });
        expect([res.status, res.json.error?.code]).toEqual([400, "INVALID_CODE"]);
    });

    it("the reset link in the inbox sets no password", async () => {
        const w = await identityWorld();
        const owner = await w.member(address);
        await w.call("POST", "/auth/forgot-password", { email: address });
        const token = await w.linkTo(address, "reset-password");
        expect((await ENDINGS[ending](w, owner)).status).toBe(200);

        const res = await w.call("POST", "/auth/reset-password", { token, password: "Thief-Passw0rd-3" });
        expect([res.status, res.json.error?.code]).toEqual([400, "INVALID_TOKEN"]);
    });
});

it("a link asked for afterwards signs in", async () => {
    const w = await identityWorld({ enableMagicLink: true });
    const owner = await w.member(address);
    expect((await ENDINGS["signing out everywhere"](w, owner)).status).toBe(200);
    await w.call("POST", "/auth/magic-link", { email: address });
    const token = await mailed(w, /auth\/magic-link\?token=([A-Za-z0-9_-]+)/);
    expect((await w.call("POST", "/auth/magic-link/verify", { token })).status).toBe(200);
});
