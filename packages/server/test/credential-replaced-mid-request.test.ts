/**
 * A password replaced while a request that carried the old one was still
 * running.
 *
 * Proving a password takes a key derivation, and hashing a new one takes
 * another, so between the read of the stored hash and the write that follows
 * from it there is time for the owner's reset to land. The write used to go
 * over it: a sign-in that upgraded an imported bcrypt hash put the old
 * password back, a password change from a stolen session replaced the one the
 * owner had just chosen, and confirming an address with its password restored
 * it. And a session opened from the old password after the reset had ended
 * them all stayed signed in.
 *
 * Each case lands the reset at one point of the other request, by its call to
 * the store, and asks who can sign in afterwards.
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import bcrypt from "bcryptjs";
import { Hono } from "hono";
import type { EmailSendOptions } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { hashToken } from "../src/auth/admin-user-ops";
import type { AuthRepository } from "../src/auth/interfaces";
import { configureJwt } from "../src/auth/jwt";
import { base32Decode, generateTotp } from "../src/auth/mfa";
import { hashPassword } from "../src/auth/password";
import { createAuthRoutes, type AuthModuleConfig } from "../src/auth/routes";
import { MemoryAuthStore } from "./helpers/memory-auth-store";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const OWNER = "owner@corp.com";
const OLD = "Old-Passw0rd-1";
const NEW = "New-Passw0rd-2";
const THIEF = "Thief-Passw0rd-3";

beforeAll(() => configureJwt({ secret: "credential-replaced-mid-request-secret-32ch", accessExpiresIn: "1h" }));

type Call = keyof AuthRepository;

async function world(options: { hash?: string; emailVerified?: boolean; config?: Partial<AuthModuleConfig> } = {}) {
    const store = new MemoryAuthStore();
    const { id: uid } = store.seedUser(OWNER);
    const account = store.users.get(uid)!;
    account.passwordHash = options.hash ?? await hashPassword(OLD);
    account.emailVerified = options.emailVerified ?? true;

    const repo = store.repo();
    /** What happens right before, or right after, the next call to one method of the store. */
    const moments: { call: Call; when: "before" | "after"; run: () => Promise<unknown> }[] = [];
    const authRepo = new Proxy(repo, {
        get(target, name, receiver) {
            const method: unknown = Reflect.get(target, name, receiver);
            if (typeof method !== "function") return method;
            const due = async (when: "before" | "after") => {
                const at = moments.findIndex(moment => moment.call === name && moment.when === when);
                if (at >= 0) await moments.splice(at, 1)[0].run();
            };
            return async (...args: unknown[]) => {
                await due("before");
                const result: unknown = await Reflect.apply(method, target, args);
                await due("after");
                return result;
            };
        }
    });
    const mails: EmailSendOptions[] = [];
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/auth", createAuthRoutes({
        authRepo,
        enableMagicLink: true,
        emailService: { isConfigured: () => true, send: async (mail: EmailSendOptions) => { mails.push(mail); return { messageId: "m" }; } },
        emailConfig: { from: "noreply@app.test", appName: "TestApp", resetPasswordUrl: "https://app.test" },
        ...options.config
    }));

    const post = async (path: string, body: unknown, token?: string) => {
        const res = await app.request(path, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify(body)
        });
        const json = await res.json();
        return { status: res.status, json, code: json.error?.code };
    };
    const login = (password: string) => post("/auth/login", { email: OWNER, password });
    return {
        store,
        uid,
        post,
        login,
        /** The owner resets the password from a link in their inbox. */
        async reset(): Promise<void> {
            await repo.createPasswordResetToken(uid, hashToken("reset"), new Date(Date.now() + 60_000));
            expect((await post("/auth/reset-password", { token: "reset", password: NEW })).status).toBe(200);
        },
        land(when: "before" | "after", call: Call, run: () => Promise<unknown>): void {
            moments.push({ call, when, run });
        },
        landed: () => moments.length === 0,
        /** Whether anything a request was answered with still opens the account. */
        async opens(answer: { json: { tokens?: { accessToken: string; refreshToken: string } } }): Promise<boolean> {
            const tokens = answer.json.tokens;
            if (!tokens) return false;
            const me = await app.request("/auth/me", { headers: { Authorization: `Bearer ${tokens.accessToken}` } });
            const refreshed = await post("/auth/refresh", { refreshToken: tokens.refreshToken });
            return me.status === 200 || refreshed.status === 200;
        },
        async ownerIsIn(): Promise<void> {
            expect((await login(OLD)).code).toBe("INVALID_CREDENTIALS");
            expect((await login(NEW)).status).toBe(200);
        }
    };
}

describe("a reset that lands while the old password is being used", () => {
    it.each(["scrypt", "bcrypt"] as const)("survives a sign-in with it (%s), which gets no session", async (algorithm) => {
        for (const [when, call] of [["after", "getUserByEmail"], ["before", "createRefreshToken"], ["after", "createRefreshToken"]] as const) {
            const w = await world({ hash: algorithm === "bcrypt" ? await bcrypt.hash(OLD, 4) : undefined });
            w.land(when, call, w.reset);

            const answer = await w.login(OLD);

            expect(w.landed()).toBe(true);
            expect({ when, call, status: answer.status, code: answer.code }).toEqual({ when, call, status: 401, code: "INVALID_CREDENTIALS" });
            await w.ownerIsIn();
        }
    });

    it("survives the upgrade of an imported hash", async () => {
        const w = await world({ hash: await bcrypt.hash(OLD, 4) });
        w.land("before", "updatePassword", w.reset);

        const answer = await w.login(OLD);

        expect(w.landed()).toBe(true);
        expect(answer.status).toBe(401);
        await w.ownerIsIn();
    });

    it("survives a password change from a stolen session", async () => {
        for (const [when, call] of [["after", "getUserById"], ["before", "updatePassword"], ["before", "createRefreshToken"]] as const) {
            const w = await world();
            const stolen = (await w.login(OLD)).json.tokens.accessToken;
            w.land(when, call, w.reset);

            const answer = await w.post("/auth/change-password", { oldPassword: OLD, newPassword: THIEF }, stolen);

            expect(w.landed()).toBe(true);
            expect({ when, call, status: answer.status, code: answer.code }).toEqual({ when, call, status: 401, code: "INVALID_CREDENTIALS" });
            expect((await w.login(THIEF)).status).toBe(401);
            await w.ownerIsIn();
        }
    });

    it("survives an address confirmed with the old password", async () => {
        for (const [when, call] of [["before", "updatePassword"], ["before", "createRefreshToken"]] as const) {
            const w = await world({ emailVerified: false });
            await w.store.repo().setVerificationToken(w.uid, hashToken("confirm"));
            w.land(when, call, w.reset);

            const answer = await w.post("/auth/verify-email", { token: "confirm", password: OLD });

            expect(w.landed()).toBe(true);
            expect({ when, call, status: answer.status, code: answer.code }).toEqual({ when, call, status: 401, code: "INVALID_CREDENTIALS" });
            await w.ownerIsIn();
        }
    });
});

describe("everything ended while a sign-in that needs no password was running", () => {
    const everywhere = (w: Awaited<ReturnType<typeof world>>) => async () => {
        const session = (await w.login(OLD)).json.tokens.accessToken;
        expect((await w.post("/auth/change-password", { oldPassword: OLD, newPassword: NEW }, session)).status).toBe(200);
    };

    it("ends a magic link's session too", async () => {
        const w = await world();
        await w.store.repo().createMagicLinkToken(w.uid, hashToken("link"), new Date(Date.now() + 60_000));
        w.land("after", "markMagicLinkTokenUsed", everywhere(w));

        const answer = await w.post("/auth/magic-link/verify", { token: "link" });

        expect(answer.code).toBe("INVALID_TOKEN");
        expect(await w.opens(answer)).toBe(false);
    });

    it("ends the session a second factor completed", async () => {
        const w = await world();
        const session = (await w.login(OLD)).json.tokens.accessToken;
        const enrolled = (await w.post("/auth/mfa/enroll", { password: OLD }, session)).json;
        const code = () => generateTotp(base32Decode(enrolled.totp.secret));
        expect((await w.post("/auth/mfa/verify", { factorId: enrolled.factor.id, code: code() }, session)).status).toBe(200);
        // The code of this half minute, spent just now, is the one presented next.
        w.store.factors[0].lastUsedCounter = null;
        const { mfaToken } = (await w.login(OLD)).json.error.details;
        const { challengeId } = (await w.post("/auth/mfa/challenge", { factorId: enrolled.factor.id }, mfaToken)).json;
        // The token's `iat` is whole seconds: one of the same second as the reset is let through.
        await new Promise(resolve => setTimeout(resolve, 1100));
        w.land("before", "createRefreshToken", w.reset);

        const answer = await w.post("/auth/mfa/challenge/verify", { challengeId, code: code() }, mfaToken);

        expect(w.landed()).toBe(true);
        expect(answer.code).toBe("SESSION_REVOKED");
        expect(await w.opens(answer)).toBe(false);
    });
});

describe("two honest sign-ins at once", () => {
    it("both succeed on an imported hash, whichever of them upgrades it", async () => {
        const w = await world({ hash: await bcrypt.hash(OLD, 4) });
        const [one, two] = await Promise.all([w.login(OLD), w.login(OLD)]);
        expect([one.status, two.status]).toEqual([200, 200]);
        expect(w.store.users.get(w.uid)?.passwordHash?.startsWith("$2")).toBe(false);
        expect((await w.login(OLD)).status).toBe(200);
    });

    it("do not stop a password change that ran as one of them upgraded the hash", async () => {
        const w = await world({ hash: await bcrypt.hash(OLD, 4) });
        const session = (await w.login(OLD)).json.tokens.accessToken;
        w.store.users.get(w.uid)!.passwordHash = await bcrypt.hash(OLD, 4);
        w.land("before", "updatePassword", () => w.login(OLD));

        const answer = await w.post("/auth/change-password", { oldPassword: OLD, newPassword: NEW }, session);

        expect(answer.status).toBe(200);
        expect(await w.opens(answer)).toBe(true);
        await w.ownerIsIn();
    });
});
