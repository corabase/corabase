/**
 * Everything is signed out while a session is in the middle of something that
 * outlives it: linking a provider, moving the address, confirming a second
 * factor, making an API key, approving a device.
 *
 * Each checks the session, then takes a while (a provider's answer, a password,
 * the app's own hook), then writes. What was written after the sign-out stayed,
 * and was a way back in that the sign-out had been meant to close.
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { z } from "zod";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { createPersonalKeyRoutes } from "../src/auth/api-keys/api-key-routes";
import type { AuthRepository } from "../src/auth/interfaces";
import { configureJwt } from "../src/auth/jwt";
import { base32Decode, generateTotp } from "../src/auth/mfa";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { identityWorld, MEMBER_PASSWORD, type SignedIn } from "./helpers/identity-world";
import { memoryDeviceStore } from "./helpers/memory-device-store";
import { fakeApiKeyStore, maskedApiKey } from "./helpers/server-a-g1-fakes";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "ended-while-acting-secret-at-least-32-chars", accessExpiresIn: "1h" }));

async function world() {
    const devices = memoryDeviceStore();
    const w = await identityWorld({
        limiters: createAuthLimiters(),
        deviceLogin: { store: devices.store, verificationUrl: "https://app.test/device" },
        oauthProviders: [{
            id: "acme",
            schema: z.object({ code: z.string() }),
            verify: async () => ({ providerId: "thief-1", email: "thief@evil.test", emailVerified: true })
        }]
    });
    return { ...w, devices };
}
type World = Awaited<ReturnType<typeof world>>;

/** Sign everything out right before the store's next call to `name`. The routes read the repository's own members. */
function signOutBefore(w: World, owner: SignedIn, target: object, name: string): { happened: () => boolean } {
    const original: unknown = Reflect.get(target, name);
    let happened = false;
    Reflect.set(target, name, async (...args: unknown[]) => {
        if (!happened) {
            happened = true;
            // The factor makes a code part of every later sign-in, so the owner's own session does it.
            expect((await w.call("DELETE", "/auth/sessions", undefined, owner.tokens.accessToken)).status).toBe(200);
        }
        if (typeof original !== "function") throw new Error(`no ${name}`);
        return Reflect.apply(original, target, args);
    });
    return { happened: () => happened };
}

describe("signed out everywhere in the middle of", () => {
    const REFUSED = { status: 401, json: { error: { code: "SESSION_REVOKED" } } };
    let repo: AuthRepository;

    /** A world whose repository the test can reach, since the adapter is built over it. */
    async function reachable() {
        const w = await world();
        repo = w.repository;
        return { w, owner: await w.member("owner@corp.com") };
    }

    it("linking a provider: it is not linked", async () => {
        const { w, owner } = await reachable();
        const { linkProof } = (await w.call("POST", "/auth/link/acme/start", { password: MEMBER_PASSWORD }, owner.tokens.accessToken)).json;
        const signOut = signOutBefore(w, owner, repo, "linkUserIdentity");
        expect(await w.call("POST", "/auth/link/acme", { code: "c", linkProof }, owner.tokens.accessToken)).toMatchObject(REFUSED);
        expect(signOut.happened()).toBe(true);
        expect(w.store.providersOf(owner.user.uid)).toEqual([]);
    });

    it("changing the address: nothing waits, and no link is mailed", async () => {
        const { w, owner } = await reachable();
        const signOut = signOutBefore(w, owner, repo, "setPendingEmailChange");
        expect(await w.call("POST", "/auth/change-email", { newEmail: "thief@evil.test", password: MEMBER_PASSWORD }, owner.tokens.accessToken)).toMatchObject(REFUSED);
        expect(signOut.happened()).toBe(true);
        expect(w.store.pendingEmailChanges.size).toBe(0);
        expect(w.mails.filter(mail => mail.to === "thief@evil.test")).toEqual([]);
    });

    it("confirming the first factor: the account has none, so its owner is not asked for it", async () => {
        const { w, owner } = await reachable();
        const { factor, totp } = (await w.call("POST", "/auth/mfa/enroll", { password: MEMBER_PASSWORD }, owner.tokens.accessToken)).json;
        const signOut = signOutBefore(w, owner, repo, "verifyMfaFactor");
        const code = generateTotp(base32Decode(totp.secret));
        expect(await w.call("POST", "/auth/mfa/verify", { factorId: factor.id, code }, owner.tokens.accessToken)).toMatchObject(REFUSED);
        expect(signOut.happened()).toBe(true);
        expect((await w.call("POST", "/auth/login", { email: "owner@corp.com", password: MEMBER_PASSWORD })).status).toBe(200);
    });

    it("approving a device: the device is not signed in", async () => {
        const { w, owner } = await reachable();
        const { userCode, deviceCode } = (await w.call("POST", "/auth/device", {})).json;
        const signOut = signOutBefore(w, owner, w.devices.store, "decide");
        await w.call("POST", "/auth/device/approve", { userCode }, owner.tokens.accessToken);
        expect(signOut.happened()).toBe(true);
        expect((await w.call("POST", "/auth/device/token", { deviceCode })).json.error.code).toBe("invalid_grant");
    });

    it("making an API key: the key is revoked", async () => {
        const { w, owner } = await reachable();
        const live = new Set<string>();
        const store = fakeApiKeyStore({
            createApiKey: async (request, uid) => {
                live.add("k");
                return { ...maskedApiKey({ id: "k", name: request.name, kind: "personal", owner_uid: uid }), key: "rk_live_x" };
            },
            revokeApiKey: async (id) => live.delete(id)
        });
        const app = new Hono<HonoEnv>();
        app.route("/keys", createPersonalKeyRoutes({ store, enabled: true, resolveRoles: async () => ["admin"], revocationRepo: repo }));
        const signOut = signOutBefore(w, owner, store, "createApiKey");
        const res = await app.request("/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.tokens.accessToken}` },
            body: JSON.stringify({ name: "k", scopes: ["data:read"] })
        });
        expect(signOut.happened()).toBe(true);
        expect({ status: res.status, json: await res.json() }).toMatchObject(REFUSED);
        expect([...live]).toEqual([]);
    });
});
