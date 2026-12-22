/**
 * A change of address waiting on its link ends with the sessions.
 *
 * Following the link needs no session, so a change asked for from a stolen one
 * outlived every way its owner has of throwing the thief out: they changed
 * their password, or reset it, or signed out everywhere, and the thief then
 * followed the link in their own inbox, which moved the account there, and
 * reset its password by mail.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { cancelEmailChange } from "../src/auth/token-revocation";
import { identityWorld, MEMBER_PASSWORD, type IdentityWorld, type SignedIn } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "email-change-ends-secret-at-least-32-chars", accessExpiresIn: "1h" }));

type Door = [name: string, open: (w: IdentityWorld, owner: SignedIn) => Promise<{ status: number }>];

const DOORS: Door[] = [
    ["the owner changes their password", (w, owner) =>
        w.call("POST", "/auth/change-password", { oldPassword: MEMBER_PASSWORD, newPassword: "N3w-Passw0rd!" }, owner.tokens.accessToken)],
    ["the owner resets their password", async (w) => {
        await w.call("POST", "/auth/forgot-password", { email: "victim@corp.com" });
        return w.call("POST", "/auth/reset-password", { token: await w.linkTo("victim@corp.com", "reset-password"), password: "N3w-Passw0rd!" });
    }],
    ["the owner signs out everywhere", (w, owner) => w.call("DELETE", "/auth/sessions", undefined, owner.tokens.accessToken)],
    ["an administrator sets their password", (w, owner) => w.asAdmin("PUT", `/admin/users/${owner.user.uid}`, { password: "N3w-Passw0rd!" })],
    ["an administrator mails them a reset", (w, owner) => w.asAdmin("POST", `/admin/users/${owner.user.uid}/reset-password`, {})],
    ["an administrator disables the account", (w, owner) => w.asAdmin("PUT", `/admin/users/${owner.user.uid}`, { disabled: true })],
    ["an administrator resets their second factor", (w, owner) => w.asAdmin("DELETE", `/admin/users/${owner.user.uid}/mfa`)]
];

describe("a pending change of address", () => {
    it.each(DOORS)("is cancelled when %s", async (_name, open) => {
        const w = await identityWorld();
        const owner = await w.member("victim@corp.com");
        // Asked for from a copy of the owner's access token.
        expect((await w.call("POST", "/auth/change-email", { newEmail: "thief@evil.com" }, owner.tokens.accessToken)).status).toBe(200);
        const link = await w.linkTo("thief@evil.com", "confirm-email-change");
        expect(link).toBeDefined();

        expect((await open(w, owner)).status).toBe(200);

        const followed = await w.call("POST", "/auth/confirm-email-change", { token: link });
        expect(followed.json.error?.code).toBe("INVALID_TOKEN");
        expect(w.store.users.get(owner.user.uid)?.email).toBe("victim@corp.com");
        expect(w.store.pendingEmailChanges.size).toBe(0);
    });

    it("stays when one other device is signed out", async () => {
        const w = await identityWorld();
        const owner = await w.member("member@corp.com");
        await w.call("POST", "/auth/login", { email: "member@corp.com", password: MEMBER_PASSWORD });
        await w.call("POST", "/auth/change-email", { newEmail: "new@corp.com" }, owner.tokens.accessToken);
        const { json } = await w.call("GET", "/auth/sessions", undefined, owner.tokens.accessToken);
        const other = json.sessions.find((session: { isCurrentSession: boolean }) => !session.isCurrentSession);
        expect((await w.call("DELETE", `/auth/sessions/${other.id}`, undefined, owner.tokens.accessToken)).status).toBe(200);

        const link = await w.linkTo("new@corp.com", "confirm-email-change");
        expect((await w.call("POST", "/auth/confirm-email-change", { token: link })).status).toBe(200);
    });

    it("is not written where there is none, which a users table without the columns would refuse", async () => {
        const setPendingEmailChange = jest.fn(async () => { throw new Error("no pending_email column"); });
        await expect(cancelEmailChange({ getPendingEmailChange: async () => null, setPendingEmailChange }, "u1")).resolves.toBe(false);
        expect(setPendingEmailChange).not.toHaveBeenCalled();
    });
});
