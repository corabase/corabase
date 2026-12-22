/**
 * Signing in through a provider fills a name or a photo the account has none
 * of. It never writes over one it has.
 *
 * Every sign-in copied the provider's name and photo onto the account, so
 * whoever changed either in their account settings got the provider's back the
 * next time they signed in.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import type { OAuthProvider } from "../src/auth/interfaces";
import { configureJwt } from "../src/auth/jwt";
import { oauthCodeFlowSchema } from "../src/auth/oauth-code-flow";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "oauth-profile-fill-secret-at-least-32-chars", accessExpiresIn: "1h" }));

const GOOGLE_PHOTO = "https://google.test/photo.png";

async function world() {
    const profile: { displayName?: string; photoUrl?: string } = { displayName: "Google Name", photoUrl: GOOGLE_PHOTO };
    const google: OAuthProvider<{ code: string }> = {
        id: "google",
        schema: oauthCodeFlowSchema(),
        verify: async () => ({ providerId: "g-1", email: "person@corp.com", emailVerified: true, ...profile })
    };
    const w = await identityWorld({ oauthProviders: [google] });
    const signIn = async () => (await w.call("POST", "/auth/google", { code: "c", redirectUri: "https://app.test/cb" })).json;
    return { ...w, profile, signIn };
}

describe("a sign-in through a provider", () => {
    it("keeps the name and the photo the person chose", async () => {
        const w = await world();
        const { user, tokens } = await w.signIn();
        expect(user).toMatchObject({ displayName: "Google Name", photoURL: GOOGLE_PHOTO });
        await w.call("PATCH", "/auth/me", { displayName: "Chosen", photoURL: "https://app.test/me.png" }, tokens.accessToken);

        const again = await w.signIn();

        expect(again.user).toMatchObject({ uid: user.uid, displayName: "Chosen", photoURL: "https://app.test/me.png" });
        expect(w.store.users.get(user.uid)).toMatchObject({ displayName: "Chosen", photoUrl: "https://app.test/me.png" });
    });

    it("fills what is empty, one without the other, and answers with it", async () => {
        const w = await world();
        delete w.profile.displayName;
        delete w.profile.photoUrl;
        const { user, tokens } = await w.signIn();
        expect(user).toMatchObject({ displayName: null, photoURL: null });
        await w.call("PATCH", "/auth/me", { displayName: "Chosen" }, tokens.accessToken);

        Object.assign(w.profile, { displayName: "Google Name", photoUrl: GOOGLE_PHOTO });
        const again = await w.signIn();

        expect(again.user).toMatchObject({ displayName: "Chosen", photoURL: GOOGLE_PHOTO });
        expect(w.store.users.get(user.uid)).toMatchObject({ displayName: "Chosen", photoUrl: GOOGLE_PHOTO });
    });

    it("keeps them too when it is the first with that provider on an account that exists", async () => {
        const w = await world();
        const member = await w.member("person@corp.com");
        await w.call("PATCH", "/auth/me", { displayName: "Chosen" }, member.tokens.accessToken);

        const { user } = await w.signIn();

        expect(user).toMatchObject({ uid: member.user.uid, displayName: "Chosen", photoURL: GOOGLE_PHOTO });
    });

    it("writes nothing to an account that lacks nothing", async () => {
        const w = await world();
        const { user } = await w.signIn();
        const { updatedAt } = w.store.users.get(user.uid) ?? {};
        await new Promise(resolve => setTimeout(resolve, 5));
        await w.signIn();
        expect(w.store.users.get(user.uid)?.updatedAt).toEqual(updatedAt);
    });
});
