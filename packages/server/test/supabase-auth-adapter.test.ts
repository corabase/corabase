import { afterEach, describe, expect, it, jest } from "@jest/globals";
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
import { honoRouter } from "./helpers/hono-router";
import type { BackendServices } from "../src/backend/services";
import { processAccessControl } from "../src/auth/access";
import { defaultJwtService } from "../src/auth/jwt";
import { MemoryRateLimitStore } from "../src/auth/rate-limit-store";
import { clientAddressReader, createAuthLimiters } from "../src/auth/rate-limiter";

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

    /** An HS256 token of `USER_UUID`, with `claims` on top. */
    const tokenWith = (claims: Record<string, unknown>) => jwt.sign(
        { sub: USER_UUID, email: "ops@agency.io", role: "authenticated", ...claims },
        HS256_SECRET,
        { algorithm: "HS256", issuer: ISSUER, audience: "authenticated", expiresIn: "1h" }
    );

    it("refuses admin as a role every account gets", () => {
        expect(() => createSupabaseAuthAdapter({ supabaseUrl: SUPABASE_URL, defaultRoles: ["staff", "admin"] })).toThrow(/anybody who can sign up/);
        expect(() => resolveBootAuth(buildBootEnv({ SUPABASE_URL, AUTH_DEFAULT_ROLE: " admin " }))).toThrow(BundleError);
        expect(() => resolveBootAuth(buildBootEnv({ SUPABASE_URL, AUTH_DEFAULT_ROLE: "staff" }))).not.toThrow();
    });

    it("refuses the token of another app the user has authorized", async () => {
        const adapter = createSupabaseAuthAdapter({ supabaseUrl: SUPABASE_URL, jwtSecret: HS256_SECRET, adminUserIds: [USER_UUID] });
        expect(await adapter.verifyToken?.(tokenWith({}))).toMatchObject({ uid: USER_UUID });
        expect(await adapter.verifyToken?.(tokenWith({ client_id: "9b1d" }))).toBeNull();
    });

    it("refuses a user the project gave a database role of their own, who would run as `authenticated` here", async () => {
        const adapter = createSupabaseAuthAdapter({ supabaseUrl: SUPABASE_URL, jwtSecret: HS256_SECRET, adminUserIds: [USER_UUID] });
        for (const role of ["supplier", "postgres", "", undefined]) {
            expect(await adapter.verifyToken?.(tokenWith({ role }))).toBeNull();
        }
    });

    it("makes no administrator of somebody another app calls admin in app_metadata, and keeps their other roles", async () => {
        const options = { supabaseUrl: SUPABASE_URL, jwtSecret: HS256_SECRET };
        for (const app_metadata of [{ role: "admin" }, { role: " admin " }, { roles: ["admin"] }]) {
            expect(await createSupabaseAuthAdapter(options).verifyToken?.(tokenWith({ app_metadata: { ...app_metadata, tenant_id: "t1" } })))
                .toMatchObject({ roles: [], isAdmin: false });
        }
        expect(await createSupabaseAuthAdapter(options).verifyToken?.(tokenWith({ app_metadata: { roles: ["editor", "admin"] } })))
            .toMatchObject({ roles: ["editor"], isAdmin: false });
        expect(await createSupabaseAuthAdapter({ ...options, resolveRoles: claims => claims.app_metadata?.role === "admin" ? ["admin"] : [] })
            .verifyToken?.(tokenWith({ app_metadata: { role: "admin" } }))).toMatchObject({ isAdmin: true });
    });

    it("goes on with the last keys while Supabase does not answer, and without any says so instead of refusing the token", async () => {
        const { privateKey, jwk } = createEs256Pair("real");
        let up = false;
        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            fetchImpl: async () => up ? new Response(JSON.stringify({ keys: [jwk] })) : new Response("down", { status: 503 })
        });
        const token = (keyid: string) => jwt.sign({ sub: USER_UUID, role: "authenticated" }, privateKey,
            { algorithm: "ES256", keyid, issuer: ISSUER, audience: "authenticated", expiresIn: "3d" });
        await expect(adapter.verifyToken!(token("real"))).rejects.toMatchObject({ statusCode: 503, code: "UPSTREAM_AUTH_UNAVAILABLE" });
        up = true;
        expect(await adapter.verifyToken!(token("real"))).toMatchObject({ uid: USER_UUID });
        up = false;
        const now = Date.now();
        const clock = jest.spyOn(Date, "now");
        try {
            clock.mockReturnValue(now + 60 * 60 * 1000);
            expect(await adapter.verifyToken!(token("real"))).toMatchObject({ uid: USER_UUID });
            await expect(adapter.verifyToken!(token("rotated"))).rejects.toMatchObject({ statusCode: 503 });
            clock.mockReturnValue(now + 25 * 60 * 60 * 1000);
            await expect(adapter.verifyToken!(token("real"))).rejects.toMatchObject({ statusCode: 503 });
        } finally {
            clock.mockRestore();
        }
    });

    it("with requireMfaForAdmin, makes an administrator only of a session with a second factor", async () => {
        const options = { supabaseUrl: SUPABASE_URL, jwtSecret: HS256_SECRET, adminUserIds: [USER_UUID], defaultRoles: ["staff"], resolveRoles: () => ["admin"] };
        const strict = createSupabaseAuthAdapter({ ...options, requireMfaForAdmin: true });
        for (const claims of [{}, { aal: "aal1" }, { aal: "aal1", app_metadata: { roles: ["admin"] } }]) {
            expect(await strict.verifyToken?.(tokenWith(claims))).toMatchObject({ roles: ["staff"], isAdmin: false });
        }
        expect(await strict.verifyToken?.(tokenWith({ aal: "aal2" }))).toMatchObject({ roles: ["staff", "admin"], isAdmin: true });
        expect(await createSupabaseAuthAdapter(options).verifyToken?.(tokenWith({ aal: "aal1" }))).toMatchObject({ isAdmin: true });
    });

    it("asks Supabase for its keys once, however many made-up key ids are sent", async () => {
        const { privateKey, jwk } = createEs256Pair("real");
        let requests = 0;
        const adapter = createSupabaseAuthAdapter({
            supabaseUrl: SUPABASE_URL,
            fetchImpl: async () => { requests += 1; return new Response(JSON.stringify({ keys: [jwk] })); }
        });
        const signed = (keyid: string) => jwt.sign({ sub: USER_UUID, role: "authenticated" }, privateKey,
            { algorithm: "ES256", keyid, issuer: ISSUER, audience: "authenticated", expiresIn: "1h" });
        const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => adapter.verifyToken!(signed(`made-up-${i}`))));
        expect(answers.every(answer => answer === null)).toBe(true);
        expect(await adapter.verifyToken!(signed("real"))).toMatchObject({ uid: USER_UUID });
        expect(requests).toBe(1);
    });

    describe("its session routes", () => {
        interface Upstream { logout?: (bearer: string | null) => number; refresh?: (token: string) => number; refusal?: object }

        /** How Supabase Auth says no, and how the gateway in front of it does. */
        const BY_AUTH = { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" };
        const BY_GATEWAY = { message: "Invalid API key", hint: "Double check your Supabase `anon` or `service_role` API key." };

        /** The routes over a Supabase that answers as told, and what it was asked. */
        function routes(upstream: Upstream = {}, secure = false) {
            const asked: string[] = [];
            const adapter = createSupabaseAuthAdapter({
                supabaseUrl: SUPABASE_URL,
                anonKey: "anon",
                jwtSecret: HS256_SECRET,
                cookieAuth: { sameSite: "Lax", secure },
                fetchImpl: async (input, init) => {
                    const url = String(input);
                    if (url.includes("/logout")) {
                        const bearer = new Headers(init?.headers).get("authorization");
                        asked.push(`logout ${bearer === `Bearer ${fresh}` ? "fresh" : "sent"}`);
                        const status = upstream.logout?.(bearer) ?? 204;
                        return new Response(status === 204 ? null : JSON.stringify(upstream.refusal ?? BY_AUTH), { status });
                    }
                    const { refresh_token } = JSON.parse(String(init?.body)) as { refresh_token: string };
                    asked.push(`refresh ${refresh_token}`);
                    const status = upstream.refresh?.(refresh_token) ?? 200;
                    if (status !== 200) return new Response(JSON.stringify(upstream.refusal ?? BY_AUTH), { status });
                    return new Response(JSON.stringify({ access_token: fresh, refresh_token: `${refresh_token}-next`, expires_in: 3600 }), { status });
                }
            });
            const fresh = tokenWith({ session_id: "fresh" });
            const services: BackendServices = {
                jwt: defaultJwtService(),
                access: processAccessControl,
                authLimiters: createAuthLimiters(),
                rateLimitStore: new MemoryRateLimitStore(),
                clientAddress: clientAddressReader(),
                tables: () => []
            };
            const app = new Hono<HonoEnv>();
            // Limiters of its own, as each backend has: a test spends nobody else's.
            app.use("*", async (c, next) => {
                c.set("services", services);
                await next();
            });
            app.route("/api/auth", honoRouter(adapter.createAuthRoutes?.()));
            const post = (path: string, headers: Record<string, string> = {}) => app.request(`https://app.example.test/api/auth/${path}`, {
                method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}"
            });
            return { asked, post };
        }
        const COOKIE = "__rb_refresh";
        const bearer = { Authorization: `Bearer ${tokenWith({})}` };

        it("ends the session with the refresh token when the access token no longer does", async () => {
            const { asked, post } = routes({ logout: sent => sent === bearer.Authorization ? 401 : 204 });
            const answer = await post("logout", { ...bearer, Cookie: `${COOKIE}=kept` });
            expect(answer.status).toBe(200);
            expect(asked).toEqual(["logout sent", "refresh kept", "logout fresh"]);
            expect(answer.headers.get("set-cookie")).toContain("Max-Age=0");
        });

        it("counts a session Supabase no longer knows as signed out", async () => {
            const { post } = routes({ logout: () => 403, refresh: () => 400 });
            expect((await post("logout", { ...bearer, Cookie: `${COOKIE}=gone` })).status).toBe(200);
        });

        it("does not say signed out when Supabase did not confirm it, and keeps the cookie to try again", async () => {
            const { post } = routes({ logout: () => 503 });
            const answer = await post("logout", { ...bearer, Cookie: `${COOKIE}=kept` });
            expect(answer.status).toBe(503);
            expect(answer.headers.get("set-cookie")).toBeNull();
        });

        it("ends no session because the gateway refuses this server's key", async () => {
            const { post } = routes({ logout: () => 401, refresh: () => 401, refusal: BY_GATEWAY });
            for (const path of ["refresh", "logout"]) {
                const answer = await post(path, { ...bearer, Cookie: `${COOKIE}=kept` });
                expect([path, answer.status]).toEqual([path, 503]);
                expect(answer.headers.get("set-cookie")).toBeNull();
            }
            const over = await routes({ refresh: () => 400 }).post("refresh", { Cookie: `${COOKIE}=gone` });
            expect(over.status).toBe(401);
            expect(over.headers.get("set-cookie")).toContain("Max-Age=0");
        });

        it("refreshes a browser by the __Host- cookie, never by one a sibling host could have set", async () => {
            const { asked, post } = routes({}, true);
            const origin = { Origin: "https://app.example.test" };
            expect((await post("refresh", { ...origin, Cookie: `${COOKIE}=planted` })).status).toBe(401);
            expect((await post("refresh", { ...origin, Cookie: `${COOKIE}=planted; __Host-corabase_refresh=own` })).status).toBe(200);
            expect(asked).toEqual(["refresh own"]);
        });

        it("limits how often one address has it ask Supabase", async () => {
            const { asked, post } = routes();
            let last = 0;
            for (let i = 0; i <= 1000 && last !== 429; i++) last = (await post("refresh", { Cookie: `${COOKIE}=t` })).status;
            expect(last).toBe(429);
            expect(asked.length).toBeLessThanOrEqual(1000);
        });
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
                return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials" }), { status: 400 });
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
                return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid login credentials" }), { status: 400 });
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
