/**
 * Saving a profile that has no photo. The account settings form sends the
 * photo field as it stands, empty for anyone without one, and `PATCH /auth/me`
 * refused that as an invalid URL — so the name could not be saved either.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "profile-without-photo-secret-at-least-32", accessExpiresIn: "1h" }));

describe("PATCH /auth/me", () => {
    it.each([["an empty string", ""], ["null", null]])("takes %s for no photo, and stores none", async (_name, photoURL) => {
        const w = await identityWorld();
        const { user, tokens } = await w.member("me@corp.com");
        await w.call("PATCH", "/auth/me", { photoURL: "https://corp.com/me.png" }, tokens.accessToken);

        const saved = await w.call("PATCH", "/auth/me", { displayName: "Ann", photoURL }, tokens.accessToken);

        expect(saved.status).toBe(200);
        expect(saved.json.user).toMatchObject({ displayName: "Ann", photoURL: null });
        expect(w.store.users.get(user.uid)?.photoUrl).toBeNull();
    });

    it("leaves the photo alone when it is not sent", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        await w.call("PATCH", "/auth/me", { photoURL: "https://corp.com/me.png" }, tokens.accessToken);
        const saved = await w.call("PATCH", "/auth/me", { displayName: "Ann" }, tokens.accessToken);
        expect(saved.json.user.photoURL).toBe("https://corp.com/me.png");
    });

    it("still refuses text that is no URL", async () => {
        const w = await identityWorld();
        const { tokens } = await w.member("me@corp.com");
        expect((await w.call("PATCH", "/auth/me", { photoURL: "me.png" }, tokens.accessToken)).status).toBe(400);
    });
});
