import { afterEach, describe, expect, it } from "@jest/globals";
import { generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import { Hono } from "hono";
import { AUTH_FLOW_HEADER } from "@corabase/types";
import {
    createSupabaseAuthAdapter,
    SUPABASE_AUTH_ADAPTER_ID
} from "../src/auth/supabase-auth-adapter";
import { resetJwksCache } from "../src/auth/oidc-id-token";
import { resolveBootAuth } from "../src/boot/options";
import { BundleError } from "../src/boot/bundle";
import { corabaseEnvSchema } from "../src/env";
import { bootEnvExtension, type CorabaseBootEnv } from "../src/boot/env";
import type { HonoEnv } from "../src/api/types";
import { isAuthAdapter } from "../src/auth/require-auth";

const SUPABASE_URL = "https://acmeproj.supabase.co";
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const HS256_SECRET = "supabase-hs256-jwt-secret-at-least-32-chars";
const SERVICE_KEY = "corabase-service-key-at-least-32-chars-long";
const USER_UUID = "550e8400-e29b-41d4-a716-446655440000";

function createEs256Pair(kid = "sb-key-1") {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    return {
        privateKey,
        jwk: {
            ...jwk,
            kid,
            alg: "ES256",
            use: "sig"
        }
    };
}

function buildBootEnv(overrides: Partial<CorabaseBootEnv>): CorabaseBootEnv {
    const base = corabaseEnvSchema.parse({
        DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/postgres",
        JWT_SECRET: "a".repeat(48)
    });
    const ext = bootEnvExtension.parse({});
    return {
        ...base,
        ...ext,
        ...overrides
    };
}

describe("createSupabaseAuthAdapter", () => {
    afterEach(() => {
        resetJwksCache();
    });

    it("verifies asymmetric ES256 Supabase tokens via JWKS and preserves the UUID sub", async () => {
        const { privateKey, jwk } = createEs256Pair("es-kid-1");
        let jwksRequests = 0;

        const fetchMock: typeof fetch = async (input) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            if (url === `${ISSUER}/.well-known/jwks.json`) {
                jwksRequests += 1;
                return new Response(JSON.stringify({ keys: [jwk] }), {
                    status: 200,
                    headers: { "Content-Type": "application/json" }
                });
            }
            return new Response("Not Found", { status: 404 });
        };

        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: `${SUPABASE_URL}/`,
            adminUserIds: [USER_UUID.toUpperCase()],
            defaultRoles: ["staff"],
            fetchImpl: fetchMock
        });

        expect(adapter.id).toBe(SUPABASE_AUTH_ADAPTER_ID);
        expect((await adapter.getCapabilities()).hasBuiltInAuthRoutes).toBe(false);

        const token = jwt.sign(
            {
                sub: USER_UUID,
                email: "founder@agency.io",
                role: "authenticated",
                app_metadata: { provider: "email", roles: ["ops"] },
                user_metadata: {
                    full_name: "Ada Lovelace",
                    avatar_url: "https://example.com/ada.png",
                    roles: ["super_hacker"]
                }
            },
            privateKey,
            {
                algorithm: "ES256",
                keyid: "es-kid-1",
                issuer: ISSUER,
                audience: "authenticated",
                expiresIn: "1h"
            }
        );

        const user = await adapter.verifyRequest(
            new Request("http://localhost/api/data/orders", {
                headers: { Authorization: `Bearer ${token}` }
            })
        );

        expect(jwksRequests).toBe(1);
        expect(user).not.toBeNull();
        expect(user?.uid).toBe(USER_UUID);
        expect(user?.email).toBe("founder@agency.io");
        expect(user?.displayName).toBe("Ada Lovelace");
        expect(user?.photoUrl).toBe("https://example.com/ada.png");
        // Includes defaultRoles ("staff"), app_metadata.roles ("ops"), and adminUserIds ("admin"),
        // while ignoring user_metadata.roles ("super_hacker").
        expect(user?.roles).toEqual(["staff", "ops", "admin"]);
        expect(user?.isAdmin).toBe(true);
    });

    it("verifies legacy HS256 Supabase tokens when jwtSecret is configured and ignores user_metadata privilege escalation", async () => {
        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            jwtSecret: HS256_SECRET,
            serviceKey: SERVICE_KEY
        });

        const token = jwt.sign(
            {
                sub: USER_UUID,
                email: "member@client.com",
                role: "authenticated",
                app_metadata: { role: "editor" },
                user_metadata: { role: "admin", roles: ["admin"] }
            },
            HS256_SECRET,
            {
                algorithm: "HS256",
                issuer: ISSUER,
                audience: "authenticated",
                expiresIn: "1h"
            }
        );

        const verified = await adapter.verifyToken?.(token);
        expect(verified).not.toBeNull();
        expect(verified?.uid).toBe(USER_UUID);
        expect(verified?.roles).toEqual(["editor"]);
        expect(verified?.isAdmin).toBe(false);

        const serviceCaller = await adapter.verifyToken?.(SERVICE_KEY);
        expect(serviceCaller?.uid).toBe("service");
        expect(serviceCaller?.isAdmin).toBe(true);
    });

    it("rejects Supabase anon and service_role API keys even when signed with the project JWT secret", async () => {
        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            jwtSecret: HS256_SECRET
        });

        for (const apiKeyRole of ["anon", "service_role"]) {
            const projectApiKey = jwt.sign(
                {
                    role: apiKeyRole,
                    sub: USER_UUID
                },
                HS256_SECRET,
                {
                    algorithm: "HS256",
                    issuer: ISSUER,
                    audience: "authenticated",
                    expiresIn: "10y"
                }
            );
            const result = await adapter.verifyToken?.(projectApiKey);
            expect(result).toBeNull();
        }
    });

    it("never makes an admin of somebody by the address their token carries", async () => {
        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            jwtSecret: HS256_SECRET,
            adminUserIds: [USER_UUID]
        });
        const sign = (claims: Record<string, unknown>) => jwt.sign(
            { email: "admin@agency.io", role: "authenticated", ...claims },
            HS256_SECRET,
            { algorithm: "HS256", issuer: ISSUER, audience: "authenticated", expiresIn: "1h" }
        );

        // Signed up by somebody else with the admin's address: Supabase says
        // it is confirmed when "Confirm email" is off.
        const stranger = await adapter.verifyToken?.(sign({
            sub: "22222222-2222-4222-8222-222222222222",
            email_verified: true,
            user_metadata: { email_verified: true, sub: USER_UUID }
        }));
        expect(stranger?.roles).toEqual([]);
        expect(stranger?.isAdmin).toBe(false);

        const guest = await adapter.verifyToken?.(sign({ sub: USER_UUID, is_anonymous: true }));
        expect(guest?.isAnonymous).toBe(true);
        expect(guest?.isAdmin).toBe(false);

        expect((await adapter.verifyToken?.(sign({ sub: USER_UUID })))?.isAdmin).toBe(true);
    });

    it("refuses an email address where it takes a user id", () => {
        expect(() => createSupabaseAuthAdapter({ supabaseUrl: SUPABASE_URL, adminUserIds: ["admin@agency.io"] }))
            .toThrow(/adminUserIds takes Supabase user ids/);
    });

    it("proxies /login, /refresh (cookie + probe + JSON flow), /me, and /logout against GoTrue when anonKey is provided", async () => {
        const issuedAccessToken = jwt.sign(
            {
                sub: USER_UUID,
                email: "ops@agency.io",
                role: "authenticated",
                app_metadata: { provider: "email", roles: ["ops"] },
                user_metadata: { full_name: "Ops Lead" }
            },
            HS256_SECRET,
            { algorithm: "HS256", issuer: ISSUER, audience: "authenticated", expiresIn: "1h" }
        );

        let logoutCalledWithBearer: string | null = null;
        const fetchMock: typeof fetch = async (input, init) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const headers = new Headers(init?.headers);
            expect(headers.get("apikey")).toBe("sb-publishable-anon-key");

            if (url === `${ISSUER}/token?grant_type=password`) {
                const raw = typeof init?.body === "string" ? JSON.parse(init.body) : {};
                if (raw.email === "ops@agency.io" && raw.password === "correct-horse-battery") {
                    return new Response(
                        JSON.stringify({
                            access_token: issuedAccessToken,
                            refresh_token: "sb-refresh-token-1",
                            expires_in: 3600,
                            token_type: "bearer"
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
            }

            if (url === `${ISSUER}/token?grant_type=refresh_token`) {
                const raw = typeof init?.body === "string" ? JSON.parse(init.body) : {};
                if (raw.refresh_token === "sb-refresh-token-1") {
                    return new Response(
                        JSON.stringify({
                            access_token: issuedAccessToken,
                            refresh_token: "sb-refresh-token-2",
                            expires_in: 3600,
                            token_type: "bearer"
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
            }

            if (url === `${ISSUER}/logout?scope=local`) {
                logoutCalledWithBearer = headers.get("authorization");
                return new Response(null, { status: 204 });
            }

            return new Response("Not Found", { status: 404 });
        };

        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            anonKey: "sb-publishable-anon-key",
            jwtSecret: HS256_SECRET,
            adminUserIds: [USER_UUID],
            cookieAuth: { sameSite: "Lax", secure: false },
            fetchImpl: fetchMock
        });

        expect(adapter.getCapabilities()).toMatchObject({
            hasBuiltInAuthRoutes: true,
            emailPasswordLogin: true,
            registrationEnabled: false,
            magicLink: false,
            passwordReset: false
        });

        const app = new Hono<HonoEnv>();
        const authRouter = adapter.createAuthRoutes?.();
        expect(authRouter).toBeDefined();
        if (!authRouter) return;
        app.route("/api/auth", new Hono<HonoEnv>().mount("/", authRouter.fetch));

        // 1. Probe refresh with no cookie returns 204 No Content
        const probeRes = await app.request("http://localhost/api/auth/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ probe: true })
        });
        expect(probeRes.status).toBe(204);

        // 2. Bad password returns 401 INVALID_CREDENTIALS
        const badLogin = await app.request("http://localhost/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "ops@agency.io", password: "wrong" })
        });
        expect(badLogin.status).toBe(401);

        // 3. Cookie-mode login redacts refreshToken from body and sets HttpOnly cookie
        const loginRes = await app.request("http://localhost/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "ops@agency.io", password: "correct-horse-battery" })
        });
        expect(loginRes.status).toBe(200);
        const setCookie = loginRes.headers.get("set-cookie") ?? "";
        expect(setCookie).toContain("sb-refresh-token-1");
        expect(setCookie).toContain("HttpOnly");
        const loginJson = await loginRes.json();
        expect(loginJson.tokens.refreshToken).toBe("");
        expect(loginJson.user.uid).toBe(USER_UUID);
        expect(loginJson.user.roles).toEqual(["ops", "admin"]);

        // 4. JSON-flow refresh returns the rotated refresh token in body
        const refreshRes = await app.request("http://localhost/api/auth/refresh", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                [AUTH_FLOW_HEADER]: "json"
            },
            body: JSON.stringify({ refreshToken: "sb-refresh-token-1" })
        });
        expect(refreshRes.status).toBe(200);
        const refreshJson = await refreshRes.json();
        expect(refreshJson.tokens.refreshToken).toBe("sb-refresh-token-2");
        expect(refreshJson.tokens.accessToken).toBe(issuedAccessToken);

        // 5. GET /me returns the authenticated Supabase profile
        const meRes = await app.request("http://localhost/api/auth/me", {
            headers: { Authorization: `Bearer ${issuedAccessToken}` }
        });
        expect(meRes.status).toBe(200);
        const meJson = await meRes.json();
        expect(meJson.user.uid).toBe(USER_UUID);
        expect(meJson.user.displayName).toBe("Ops Lead");

        // 6. POST /logout notifies GoTrue and clears the refresh cookie
        const logoutRes = await app.request("http://localhost/api/auth/logout", {
            method: "POST",
            headers: { Authorization: `Bearer ${issuedAccessToken}` }
        });
        expect(logoutRes.status).toBe(200);
        expect(logoutCalledWithBearer).toBe(`Bearer ${issuedAccessToken}`);
        expect(logoutRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
    });
});

describe("resolveBootAuth", () => {
    it("returns a CorabaseAuthConfig when no SUPABASE_* variables are set", () => {
        const resolved = resolveBootAuth(buildBootEnv({}));
        expect(isAuthAdapter(resolved)).toBe(false);
    });

    it("returns a Supabase AuthAdapter when SUPABASE_URL is set", async () => {
        const resolved = resolveBootAuth(
            buildBootEnv({
                SUPABASE_URL,
                SUPABASE_ANON_KEY: "sb-anon-key",
                SUPABASE_JWT_SECRET: HS256_SECRET,
                SUPABASE_ADMIN_USER_IDS: `11111111-1111-4111-8111-111111111111, ${USER_UUID} `
            })
        );
        expect(isAuthAdapter(resolved)).toBe(true);
        if (!isAuthAdapter(resolved)) return;
        expect(resolved.id).toBe(SUPABASE_AUTH_ADAPTER_ID);
        expect((await resolved.getCapabilities()).hasBuiltInAuthRoutes).toBe(true);

        const token = jwt.sign(
            { sub: USER_UUID, email: "cto@agency.io", role: "authenticated" },
            HS256_SECRET,
            { algorithm: "HS256", issuer: ISSUER, audience: "authenticated", expiresIn: "1h" }
        );
        const user = await resolved.verifyToken?.(token);
        expect(user?.isAdmin).toBe(true);
    });

    it("throws a BundleError when SUPABASE_ANON_KEY or SUPABASE_JWT_SECRET is set without SUPABASE_URL", () => {
        expect(() =>
            resolveBootAuth(buildBootEnv({ SUPABASE_ANON_KEY: "sb-anon-only" }))
        ).toThrow(BundleError);
    });
});
