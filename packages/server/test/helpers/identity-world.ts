/**
 * The built-in auth adapter over a store that keeps state, with the mail it
 * sends: for a test that follows one account through the self-service doors
 * and the admin ones together.
 *
 * The test configures the JWT secret and mocks the logger itself.
 */
import { Hono } from "hono";
import type { EmailSendOptions } from "@corabase/types";
import { errorHandler } from "../../src/api/errors";
import type { HonoEnv } from "../../src/api/types";
import { createBuiltinAuthAdapter, type BuiltinAuthAdapterConfig } from "../../src/auth/builtin-auth-adapter";
import { generateAccessToken } from "../../src/auth/jwt";
import { honoRouter } from "./hono-router";
import { MemoryAuthStore } from "./memory-auth-store";

export const MEMBER_PASSWORD = "Passw0rd-Member";

export interface SignedIn {
    user: { uid: string; email: string };
    tokens: { accessToken: string; refreshToken: string };
}

export async function identityWorld(overrides: Partial<BuiltinAuthAdapterConfig> = {}) {
    const store = new MemoryAuthStore();
    const admin = store.seedUser("admin@corp.com");
    const mails: EmailSendOptions[] = [];
    const repository = store.repo();
    const adapter = createBuiltinAuthAdapter({
        authRepository: repository,
        allowRegistration: true,
        authHooks: {
            hashPassword: async (password: string) => `hashed:${password}`,
            verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`
        },
        emailService: { isConfigured: () => true, send: async (mail: EmailSendOptions) => { mails.push(mail); return { messageId: "m" }; } },
        emailConfig: { from: "noreply@app.test", appName: "TestApp", resetPasswordUrl: "https://app.test" },
        ...overrides
    });
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/auth", honoRouter(adapter.createAuthRoutes?.()));
    app.route("/admin", honoRouter(adapter.createAdminRoutes?.()));
    const adminToken = await generateAccessToken(admin.id, ["admin"]);

    const call = async (method: string, path: string, body?: unknown, token?: string) => {
        const res = await app.request(path, {
            method,
            headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await res.text();
        return { status: res.status, json: text ? JSON.parse(text) : {} };
    };
    return {
        store,
        /** The repository the routes were built over, for a test that lands something in the middle of one. */
        repository,
        mails,
        adapter,
        app,
        call,
        asAdmin: (method: string, path: string, body?: unknown) => call(method, path, body, adminToken),
        /** The token in the last link to `screen` mailed to `to`. */
        async linkTo(to: string, screen: "reset-password" | "verify-email" | "confirm-email-change"): Promise<string | undefined> {
            const link = new RegExp(`${screen}\\?token=([A-Za-z0-9_-]+)`);
            // Some mail is sent behind the answer.
            for (let waited = 0; waited < 1000; waited += 5) {
                const token = [...mails].reverse().filter(mail => mail.to === to).map(mail => link.exec(mail.text ?? "")?.[1]).find(Boolean);
                if (token) return token;
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            return undefined;
        },
        /** An account whose address is proven, signed in. */
        async member(email: string): Promise<SignedIn> {
            const res = await call("POST", "/auth/register", { email, password: MEMBER_PASSWORD });
            await store.repo().setEmailVerified(res.json.user.uid, true);
            return res.json;
        }
    };
}

export type IdentityWorld = Awaited<ReturnType<typeof identityWorld>>;
