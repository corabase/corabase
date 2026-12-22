/**
 * `/auth/refresh` answers the user `/auth/me` does, the address they are
 * moving to included. The SDK replaces its user with the one a refresh
 * returns, so without it the settings screen's "waiting for confirmation"
 * notice went away at the first refresh.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "refresh-says-pending-email-secret-32-chars", accessExpiresIn: "1h" }));

describe("the user a refresh returns", () => {
    it("carries the address a change is waiting on", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        await w.call("POST", "/auth/change-email", { newEmail: "new@corp.com", password: MEMBER_PASSWORD }, tokens.accessToken);

        const refreshed = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        const me = await w.call("GET", "/auth/me", undefined, tokens.accessToken);

        expect(me.json.user.pendingEmail).toBe("new@corp.com");
        expect(refreshed.json.user.pendingEmail).toBe("new@corp.com");
    });

    it("says null when none is", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        const refreshed = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(refreshed.json.user.pendingEmail).toBeNull();
    });

    it("says null, not the address, once the link has expired", async () => {
        const w = await identityWorld();
        const { user, tokens } = await w.member("me@corp.com");
        w.store.pendingEmailChanges.set(user.uid, { email: "new@corp.com", tokenHash: "h", sentAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
        const refreshed = await w.call("POST", "/auth/refresh", { refreshToken: tokens.refreshToken });
        expect(refreshed.json.user.pendingEmail).toBeNull();
    });
});
