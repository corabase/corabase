import { Hono, type MiddlewareHandler } from "hono";
import jwt from "jsonwebtoken";
import { z } from "zod";
import {
    hasAdminRole,
    isReservedUserId,
    type AuthAdapter,
    type AuthAdapterCapabilities,
    type AuthenticatedUser,
    type AuthResponsePayload,
    type TransformAuthResponseContext,
    type UserManagementAdapter
} from "@corabase/types";
import { ApiError, errorHandler } from "../api/errors";
import type { HonoEnv } from "../api/types";
import { logger } from "../utils/logger";
import { extractBearerToken } from "./bearer-token";
import { clearRefreshCookie, presentedRefreshToken, readRefreshTokens, redactRefreshToken, refuseForgedSignIn } from "./cookie-utils";
import { safeCompare } from "./crypto-utils";
import { JwksUnavailableError, verifyOidcIdToken } from "./oidc-id-token";
import { defaultAuthLimiter, SUPABASE_SESSION_LIMIT, strictAuthLimiter, supabaseSessionLimiter } from "./rate-limiter";
import type { CookieAuthConfig } from "./routes";

/** The auth adapter identifier reported by {@link createSupabaseAuthAdapter}. */
export const SUPABASE_AUTH_ADAPTER_ID = "supabase";

/**
 * Verified claims extracted from a Supabase GoTrue access token.
 *
 * `sub` is the user's UUID — the exact value Postgres's `auth.uid()` returns
 * when Corabase runs with `identity: "supabase"`.
 */
export interface SupabaseJwtClaims {
    sub: string;
    iss: string;
    aud: string | string[];
    exp: number;
    iat?: number;
    email?: string;
    phone?: string;
    role?: string;
    aal?: string;
    session_id?: string;
    is_anonymous?: boolean;
    email_verified?: boolean;
    app_metadata?: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
    [claim: string]: unknown;
}

/**
 * Options for {@link createSupabaseAuthAdapter}.
 */
export interface SupabaseAuthAdapterOptions {
    /**
     * Base URL of the Supabase project (e.g. `https://xyzcompany.supabase.co`).
     *
     * Used to derive the default GoTrue issuer (`${supabaseUrl}/auth/v1`),
     * JWKS verification endpoint (`${supabaseUrl}/auth/v1/.well-known/jwks.json`),
     * and optional GoTrue sign-in/refresh proxy endpoints.
     */
    supabaseUrl: string;
    /**
     * Supabase public `anon` (or publishable) API key.
     *
     * When provided, the adapter mounts built-in `/api/auth/login`, `/refresh`,
     * `/logout`, and `/me` routes that proxy directly to Supabase GoTrue so
     * `<CorabaseShell>` / `<LoginView>` works out of the box without creating
     * `cora.users` or `cora.refresh_tokens` tables in the database.
     *
     * When omitted, the adapter verifies incoming Bearer tokens only (`hasBuiltInAuthRoutes: false`).
     */
    anonKey?: string;
    /**
     * Supabase project JWT secret for verifying `HS256`-signed user tokens.
     *
     * Asymmetric tokens (`ES256` / `RS256`) are verified automatically against
     * `${supabaseUrl}/auth/v1/.well-known/jwks.json` without a shared secret.
     * Supply `jwtSecret` if the Supabase project signs tokens with `HS256`.
     */
    jwtSecret?: string;
    /** Expected JWT `aud` claim. Defaults to `"authenticated"`. */
    audience?: string;
    /** Expected JWT `iss` claim. Defaults to `${supabaseUrl}/auth/v1`. */
    issuer?: string;
    /**
     * Supabase user ids (the UUID in Authentication → Users, a token's `sub`)
     * granted the Corabase `"admin"` role. An anonymous account is never
     * granted it.
     *
     * By id, not by email address: a Supabase token does not prove who owns
     * its address. With "Confirm email" off anybody can sign up with one that
     * is not registered yet, and Supabase records it as confirmed.
     */
    adminUserIds?: readonly string[];
    /**
     * Roles granted to every verified Supabase user before `app_metadata`
     * and `resolveRoles` are applied. Never `"admin"`, which is refused: anybody
     * who can sign up would be one.
     */
    defaultRoles?: readonly string[];
    /**
     * Grant the `"admin"` role only to a session that has passed a second
     * factor (`aal` is `"aal2"`); any other session of the same account keeps
     * its remaining roles. Off by default.
     *
     * The built-in sign-in (`anonKey`) asks for a password alone, so nobody is
     * an administrator through it with this on: sign in where your app asks for
     * the second factor, and send that session's access token.
     */
    requireMfaForAdmin?: boolean;
    /**
     * Optional callback to map verified Supabase JWT claims to additional
     * Corabase role identifiers (e.g. querying a staff/team table).
     */
    resolveRoles?: (claims: SupabaseJwtClaims) => readonly string[] | Promise<readonly string[]>;
    /**
     * Cookie settings for storing the Supabase refresh token in an `HttpOnly`
     * cookie when `anonKey` auth routes are active. Pass `false` to disable
     * cookies and use JSON token responses only.
     */
    cookieAuth?: CookieAuthConfig | false;
    /**
     * Absolute URL passed as `redirect_to` when initiating a GoTrue password
     * recovery email (`POST /api/auth/forgot-password`). When set alongside
     * `anonKey`, `passwordReset: true` is advertised in `GET /api/auth/config`.
     */
    passwordResetRedirectTo?: string;
    /**
     * External login URL advertised when `anonKey` is omitted and sign-in
     * happens in a separate host application.
     */
    externalLoginUrl?: string;
    /** Optional Corabase service key (at least 32 characters) for server-to-server calls. */
    serviceKey?: string;
    /** Optional user management implementation for the admin panel. */
    userManagement?: UserManagementAdapter;
    /** Optional hook to transform auth responses returned by `/login` and `/refresh`. */
    transformAuthResponse?: (
        response: AuthResponsePayload,
        context: TransformAuthResponseContext
    ) => AuthResponsePayload | Promise<AuthResponsePayload>;
    /** Custom `fetch` implementation for JWKS and GoTrue HTTP requests (for testing). */
    fetchImpl?: typeof fetch;
}

/** The cookie stays: with it the client can ask again, and this browser still holds the session. */
const signOutUnconfirmed = (): ApiError => ApiError.serviceUnavailable(
    "Supabase did not confirm the sign-out, so the session may still be open. Please try again.",
    "UPSTREAM_AUTH_UNAVAILABLE"
);

const upstreamUnavailable = (): ApiError => ApiError.serviceUnavailable(
    "Authentication service is temporarily unavailable. Please try again.",
    "UPSTREAM_AUTH_UNAVAILABLE"
);

/** How long Supabase is waited for. */
const GOTRUE_TIMEOUT_MS = 15 * 1000;

const SUPABASE_API_KEY_ROLES = new Set(["anon", "service_role"]);

/** The database role of a signed-in Supabase user, and the one their requests run as here. */
const SUPABASE_USER_ROLE = "authenticated";

/** A Supabase user id, in lower case. */
const SUPABASE_USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown> | undefined, key: string): string | undefined {
    if (!record) return undefined;
    const value = record[key];
    return typeof value === "string" ? value : undefined;
}

function readNumber(record: Record<string, unknown> | undefined, key: string): number | undefined {
    if (!record) return undefined;
    const value = record[key];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringArray(record: Record<string, unknown> | undefined, key: string): string[] {
    if (!record) return [];
    const value = record[key];
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const item of value) {
        if (typeof item === "string" && item.trim().length > 0) {
            out.push(item.trim());
        }
    }
    return out;
}

function normalizeSupabaseBaseUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(
            `createSupabaseAuthAdapter: supabaseUrl must be a valid http(s) URL (e.g. "https://xyz.supabase.co"), received ${JSON.stringify(rawUrl)}.`
        );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(
            `createSupabaseAuthAdapter: supabaseUrl must use http or https, received "${parsed.protocol}".`
        );
    }
    const withoutTrailing = trimmed.replace(/\/+$/, "");
    return withoutTrailing.endsWith("/auth/v1")
        ? withoutTrailing.slice(0, -"/auth/v1".length)
        : withoutTrailing;
}

function validateHttpUrl(rawUrl: string, optionName: string): string {
    const trimmed = rawUrl.trim();
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`createSupabaseAuthAdapter: ${optionName} must be a valid http(s) URL, received ${JSON.stringify(rawUrl)}.`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`createSupabaseAuthAdapter: ${optionName} must use http or https.`);
    }
    return trimmed;
}

const loginBodySchema = z.object({
    email: z.string().trim().email("Invalid email address").max(255),
    password: z.string().min(1, "Password is required").max(512)
});

const refreshBodySchema = z.object({
    refreshToken: z.string().optional(),
    probe: z.boolean().optional()
});

const forgotPasswordBodySchema = z.object({
    email: z.string().trim().email("Invalid email address").max(255)
});

/**
 * Whether Supabase Auth itself refused what it was sent. The gateway in front
 * of it answers 4xx as well, for a project key that was rotated or a wrong
 * address, and that says nothing about the person: their session goes on.
 */
async function isRefusalByAuth(response: Response): Promise<boolean> {
    if (response.status === 429 || response.status >= 500) return false;
    const body: unknown = await response.json().catch(() => null);
    if (!isRecord(body)) return false;
    return readString(body, "error_code") !== undefined
        || readString(body, "msg") !== undefined
        || (readString(body, "error") !== undefined && readString(body, "error_description") !== undefined);
}

function parseJsonBody<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    const message = parsed.error.issues.map(issue => issue.message).join(". ") || "Invalid request body";
    throw ApiError.badRequest(message, "INVALID_INPUT");
}

/**
 * First-party Supabase Auth adapter for Corabase.
 *
 * Verifies Supabase GoTrue user JWTs (`ES256` / `RS256` via JWKS, or `HS256`
 * when `jwtSecret` is provided) and preserves the user's Supabase UUID as
 * `uid` so Postgres RLS policies written against `auth.uid()` work unchanged
 * when paired with `identity: "supabase"`.
 *
 * Security invariants:
 * - Accepts only tokens whose `role` is `authenticated`: not the `anon` and
 *   `service_role` API keys, and not a user the project gave another database role.
 * - Reads Corabase roles only from server-controlled `app_metadata` (`roles` / `role`),
 *   `adminUserIds`, `defaultRoles`, and `resolveRoles` — never from end-user-writable
 *   `user_metadata`.
 * - Takes `"admin"` only from `adminUserIds` and `resolveRoles`, never from `app_metadata`.
 * - Rejects the token of another OAuth app the user has authorized (`client_id`).
 * - Refuses `"admin"` in `defaultRoles`.
 * - Prevents algorithm confusion by selecting JWKS vs HMAC strictly from the token
 *   header's `alg` against an explicit single-algorithm allowlist.
 */
export function createSupabaseAuthAdapter(options: SupabaseAuthAdapterOptions): AuthAdapter {
    const baseUrl = normalizeSupabaseBaseUrl(options.supabaseUrl);
    const anonKey = options.anonKey?.trim() || undefined;
    const jwtSecret = options.jwtSecret?.trim() || undefined;
    const audience = options.audience?.trim() || "authenticated";
    const issuer = (options.issuer?.trim() || `${baseUrl}/auth/v1`).replace(/\/+$/, "");
    const jwksUri = `${issuer}/.well-known/jwks.json`;
    const fetchImpl = options.fetchImpl ?? fetch;
    const passwordResetRedirectTo = options.passwordResetRedirectTo
        ? validateHttpUrl(options.passwordResetRedirectTo, "passwordResetRedirectTo")
        : undefined;
    const externalLoginUrl = options.externalLoginUrl
        ? validateHttpUrl(options.externalLoginUrl, "externalLoginUrl")
        : undefined;

    if (options.serviceKey !== undefined && options.serviceKey.length < 32) {
        throw new Error(
            "CORABASE_SERVICE_KEY is too short. Must be at least 32 characters."
        );
    }
    const serviceKey = options.serviceKey;

    const adminUserIds = new Set(
        (options.adminUserIds ?? [])
            .map(id => id.trim().toLowerCase())
            .filter(Boolean)
    );
    for (const id of adminUserIds) {
        if (!SUPABASE_USER_ID.test(id)) {
            throw new Error(
                `createSupabaseAuthAdapter: adminUserIds takes Supabase user ids (UUIDs), received ${JSON.stringify(id)}. ` +
                "An email address is not accepted: a Supabase token does not prove who owns it. " +
                "Copy the user's UID from Authentication → Users in the Supabase dashboard."
            );
        }
    }
    const defaultRoles = (options.defaultRoles ?? [])
        .map(role => role.trim())
        .filter(Boolean);
    if (hasAdminRole(defaultRoles)) {
        throw new Error(
            "createSupabaseAuthAdapter: defaultRoles (AUTH_DEFAULT_ROLE) cannot include \"admin\". It is given to every " +
            "Supabase account, and anybody who can sign up would administer this backend. " +
            "Name the administrators in adminUserIds (SUPABASE_ADMIN_USER_IDS)."
        );
    }

    const cookieConfig: CookieAuthConfig | undefined = options.cookieAuth === false
        ? undefined
        : (options.cookieAuth ?? {
            sameSite: "Lax",
            secure: process.env.NODE_ENV === "production"
        });

    let warnedMissingHs256Secret = false;
    let warnedDatabaseRole = false;
    let warnedMetadataAdmin = false;

    const capabilities: AuthAdapterCapabilities = {
        hasBuiltInAuthRoutes: Boolean(anonKey),
        emailPasswordLogin: Boolean(anonKey),
        registrationEnabled: false,
        passwordReset: Boolean(anonKey && passwordResetRedirectTo),
        adminPasswordReset: false,
        sessionManagement: false,
        profileUpdate: false,
        emailVerification: false,
        magicLink: false,
        anonymousLogin: false,
        enabledProviders: [],
        ...(!anonKey && externalLoginUrl ? { externalLoginUrl } : {})
    };

    async function verifyRawClaims(token: string): Promise<Record<string, unknown> | null> {
        const decoded = jwt.decode(token, { complete: true });
        if (!isRecord(decoded) || !isRecord(decoded.header)) return null;

        const alg = readString(decoded.header, "alg");
        if (!alg) return null;

        if (alg === "HS256") {
            if (!jwtSecret) {
                if (!warnedMissingHs256Secret) {
                    warnedMissingHs256Secret = true;
                    logger.warn(
                        "[auth:supabase] Received an HS256-signed JWT, but no `jwtSecret` (`SUPABASE_JWT_SECRET`) is configured. " +
                        "Set SUPABASE_JWT_SECRET for legacy HS256 Supabase projects, or enable asymmetric JWT signing keys in Supabase Auth."
                    );
                }
                return null;
            }
            try {
                const verified = jwt.verify(token, jwtSecret, {
                    algorithms: ["HS256"],
                    audience,
                    issuer,
                    clockTolerance: 60
                });
                return isRecord(verified) ? verified : null;
            } catch {
                return null;
            }
        }

        if (alg === "ES256" || alg === "RS256") {
            try {
                const verified = await verifyOidcIdToken({
                    idToken: token,
                    jwksUri,
                    issuer,
                    audience,
                    algorithms: [alg],
                    clockToleranceSec: 60,
                    fetchImpl
                });
                return isRecord(verified) ? verified : null;
            } catch (error) {
                // Nothing is known about the token, so it is not refused as a
                // bad one: that would sign the person out over an outage.
                if (error instanceof JwksUnavailableError) {
                    logger.error("[auth:supabase] Could not read Supabase's signing keys", { error: error.message });
                    throw upstreamUnavailable();
                }
                return null;
            }
        }

        return null;
    }

    function toTypedClaims(
        rawClaims: Record<string, unknown>,
        sub: string,
        appMetadata: Record<string, unknown> | undefined,
        userMetadata: Record<string, unknown> | undefined
    ): SupabaseJwtClaims {
        const rawAud = rawClaims.aud;
        const aud: string | string[] = typeof rawAud === "string"
            ? rawAud
            : Array.isArray(rawAud) && rawAud.every((item): item is string => typeof item === "string")
                ? rawAud
                : audience;

        return {
            ...rawClaims,
            sub,
            iss: readString(rawClaims, "iss") ?? issuer,
            aud,
            exp: readNumber(rawClaims, "exp") ?? 0,
            ...(readNumber(rawClaims, "iat") !== undefined ? { iat: readNumber(rawClaims, "iat") } : {}),
            ...(readString(rawClaims, "email") !== undefined ? { email: readString(rawClaims, "email") } : {}),
            ...(readString(rawClaims, "phone") !== undefined ? { phone: readString(rawClaims, "phone") } : {}),
            ...(readString(rawClaims, "role") !== undefined ? { role: readString(rawClaims, "role") } : {}),
            ...(readString(rawClaims, "aal") !== undefined ? { aal: readString(rawClaims, "aal") } : {}),
            ...(readString(rawClaims, "session_id") !== undefined ? { session_id: readString(rawClaims, "session_id") } : {}),
            ...(typeof rawClaims.is_anonymous === "boolean" ? { is_anonymous: rawClaims.is_anonymous } : {}),
            ...(typeof rawClaims.email_verified === "boolean" ? { email_verified: rawClaims.email_verified } : {}),
            ...(appMetadata ? { app_metadata: appMetadata } : {}),
            ...(userMetadata ? { user_metadata: userMetadata } : {})
        };
    }

    async function verifyToken(token: string): Promise<AuthenticatedUser | null> {
        if (!token) return null;

        if (serviceKey && safeCompare(token, serviceKey)) {
            return {
                uid: "service",
                email: "service@corabase.internal",
                roles: ["admin"],
                isAdmin: true,
                rawToken: token
            };
        }

        const rawClaims = await verifyRawClaims(token);
        if (!rawClaims) return null;

        // Only a signed-in user: not the project's API keys (`anon`,
        // `service_role`), and not somebody the project gave a database role of
        // their own. Supabase runs those requests as that role; here they would
        // run as `authenticated`, past the policies that tell the two apart.
        const pgRole = readString(rawClaims, "role");
        if (pgRole !== SUPABASE_USER_ROLE) {
            if (!warnedDatabaseRole && !(pgRole && SUPABASE_API_KEY_ROLES.has(pgRole))) {
                warnedDatabaseRole = true;
                logger.warn(
                    `[auth:supabase] Refused a token whose database role is ${JSON.stringify(pgRole ?? null)}. ` +
                    "Corabase runs every Supabase user as `authenticated`, so a user with another role cannot sign in here."
                );
            }
            return null;
        }

        // A token of another app the user has authorized ("Sign in with" this
        // Supabase project). It carries the user's id and roles, and was given
        // for what they consented to there, which was not this backend.
        if (rawClaims.client_id !== undefined && rawClaims.client_id !== null) {
            return null;
        }

        const sub = readString(rawClaims, "sub")?.trim();
        if (!sub || isReservedUserId(sub)) {
            return null;
        }

        const email = readString(rawClaims, "email") ?? "";
        const isAnonymous = rawClaims.is_anonymous === true;
        const appMetadata = isRecord(rawClaims.app_metadata) ? rawClaims.app_metadata : undefined;
        const userMetadata = isRecord(rawClaims.user_metadata) ? rawClaims.user_metadata : undefined;

        const roleList: string[] = [...defaultRoles];
        const singleAppRole = readString(appMetadata, "role")?.trim();
        for (const role of [...readStringArray(appMetadata, "roles"), ...(singleAppRole ? [singleAppRole] : [])]) {
            if (SUPABASE_API_KEY_ROLES.has(role)) continue;
            // The app beside this backend wrote it for itself: its "admin" may
            // run one tenant, and here it would be every table and the SQL console.
            if (hasAdminRole([role])) {
                if (!warnedMetadataAdmin) {
                    warnedMetadataAdmin = true;
                    logger.warn(
                        "[auth:supabase] A user's app_metadata says \"admin\", which does not make them an administrator here. " +
                        "Name administrators in SUPABASE_ADMIN_USER_IDS (adminUserIds)."
                    );
                }
                continue;
            }
            roleList.push(role);
        }

        if (!isAnonymous && adminUserIds.has(sub.toLowerCase())) {
            roleList.push("admin");
        }

        const typedClaims = toTypedClaims(rawClaims, sub, appMetadata, userMetadata);
        if (options.resolveRoles) {
            const extraRoles = await options.resolveRoles(typedClaims);
            for (const role of extraRoles) {
                const trimmed = role.trim();
                if (trimmed && !SUPABASE_API_KEY_ROLES.has(trimmed)) {
                    roleList.push(trimmed);
                }
            }
        }

        const mayAdminister = !options.requireMfaForAdmin || readString(rawClaims, "aal") === "aal2";
        const roles = [...new Set(roleList)].filter(role => mayAdminister || !hasAdminRole([role]));
        const displayName = readString(userMetadata, "full_name") ?? readString(userMetadata, "name") ?? null;
        const photoUrl = readString(userMetadata, "avatar_url") ?? readString(userMetadata, "picture") ?? null;

        return {
            uid: sub,
            email,
            displayName,
            photoUrl,
            roles,
            isAdmin: hasAdminRole(roles),
            ...(isAnonymous ? { isAnonymous: true } : {}),
            rawToken: token,
            claims: rawClaims
        };
    }

    async function verifyRequest(request: Request): Promise<AuthenticatedUser | null> {
        const token = extractBearerToken(request.headers.get("authorization"));
        if (token === undefined) return null;
        return verifyToken(token);
    }

    function buildUserPayload(user: AuthenticatedUser) {
        const rawClaims = user.claims;
        const appMetadata = isRecord(rawClaims?.app_metadata) ? rawClaims.app_metadata : undefined;
        const userMetadata = isRecord(rawClaims?.user_metadata) ? rawClaims.user_metadata : undefined;
        const providerId = readString(appMetadata, "provider") ?? "password";
        const emailVerified = rawClaims?.email_verified !== false;

        return {
            uid: user.uid,
            email: user.email,
            displayName: user.displayName ?? null,
            photoURL: user.photoUrl ?? null,
            providerId,
            isAnonymous: user.isAnonymous === true,
            emailVerified,
            roles: user.roles,
            metadata: userMetadata ? { ...userMetadata } : {}
        };
    }

    function createGoTrueRoutes(activeAnonKey: string): Hono<HonoEnv> {
        const router = new Hono<HonoEnv>();
        router.onError(errorHandler);
        router.use("/*", refuseForgedSignIn(cookieConfig));

        const rateLimitDefault: MiddlewareHandler<HonoEnv> = async (c, next) => {
            const limiter = c.var.services?.authLimiters.default ?? defaultAuthLimiter;
            return limiter(c, next);
        };
        const rateLimitSession: MiddlewareHandler<HonoEnv> = async (c, next) => {
            const limiter = c.var.services?.authLimiters.named(SUPABASE_SESSION_LIMIT) ?? supabaseSessionLimiter;
            return limiter(c, next);
        };
        const rateLimitStrict: MiddlewareHandler<HonoEnv> = async (c, next) => {
            const limiter = c.var.services?.authLimiters.strict ?? strictAuthLimiter;
            return limiter(c, next);
        };

        async function callGoTrue(pathAndQuery: string, init: RequestInit): Promise<Response> {
            try {
                return await fetchImpl(`${baseUrl}${pathAndQuery}`, {
                    signal: AbortSignal.timeout(GOTRUE_TIMEOUT_MS),
                    ...init,
                    headers: {
                        apikey: activeAnonKey,
                        "Content-Type": "application/json",
                        ...(init.headers ?? {})
                    }
                });
            } catch (error) {
                logger.error("[auth:supabase] Failed to reach Supabase GoTrue", {
                    error: error instanceof Error ? error.message : String(error)
                });
                throw ApiError.serviceUnavailable(
                    "Authentication service is temporarily unavailable. Please try again.",
                    "UPSTREAM_AUTH_UNAVAILABLE"
                );
            }
        }

        /** The gateway said no, not Supabase Auth: this server's settings are wrong, not what the person sent. */
        function refusedByGateway(status: number): ApiError {
            logger.error("[auth:supabase] Supabase refused this server's request. Check SUPABASE_URL and SUPABASE_ANON_KEY.", { status });
            return upstreamUnavailable();
        }

        async function parseTokenSession(
            response: Response,
            method: "login" | "refresh",
            request: Request
        ): Promise<{ payload: AuthResponsePayload; refreshToken: string }> {
            const body: unknown = await response.json().catch(() => null);
            if (!isRecord(body)) {
                throw ApiError.serviceUnavailable(
                    "Received an invalid response from Supabase Auth.",
                    "UPSTREAM_AUTH_INVALID"
                );
            }

            const accessToken = readString(body, "access_token");
            const refreshToken = readString(body, "refresh_token");
            if (!accessToken || !refreshToken) {
                throw ApiError.serviceUnavailable(
                    "Supabase Auth response did not include session tokens.",
                    "UPSTREAM_AUTH_INVALID"
                );
            }

            const verifiedUser = await verifyToken(accessToken);
            if (!verifiedUser) {
                throw ApiError.unauthorized(
                    "Supabase issued an access token that could not be verified by this backend. Check SUPABASE_URL and SUPABASE_JWT_SECRET.",
                    "INVALID_TOKEN"
                );
            }

            const expiresAtSec = readNumber(body, "expires_at");
            const expiresInSec = readNumber(body, "expires_in") ?? 3600;
            const accessTokenExpiresAt = expiresAtSec !== undefined
                ? expiresAtSec * 1000
                : Date.now() + expiresInSec * 1000;

            let payload: AuthResponsePayload = {
                user: buildUserPayload(verifiedUser),
                tokens: {
                    accessToken,
                    refreshToken,
                    accessTokenExpiresAt
                }
            };

            if (options.transformAuthResponse) {
                payload = await options.transformAuthResponse(payload, {
                    uid: verifiedUser.uid,
                    method,
                    request
                });
            }

            return { payload, refreshToken };
        }

        router.post("/login", rateLimitDefault, async (c) => {
            const rawBody: unknown = await c.req.json().catch(() => null);
            const { email, password } = parseJsonBody(loginBodySchema, rawBody);

            const response = await callGoTrue("/auth/v1/token?grant_type=password", {
                method: "POST",
                body: JSON.stringify({ email, password })
            });

            if (!response.ok) {
                if (response.status === 429) {
                    throw new ApiError(429, "RATE_LIMITED", "Too many sign-in attempts. Please wait and try again.");
                }
                if (response.status >= 500) {
                    throw upstreamUnavailable();
                }
                if (!(await isRefusalByAuth(response))) throw refusedByGateway(response.status);
                throw ApiError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
            }

            const { payload, refreshToken } = await parseTokenSession(response, "login", c.req.raw);
            return c.json(redactRefreshToken(payload, c, refreshToken, cookieConfig));
        });

        router.post("/refresh", rateLimitSession, async (c) => {
            const rawBody: unknown = await c.req.json().catch(() => ({}));
            const parsed = parseJsonBody(refreshBodySchema, rawBody);
            // Only the `__Host-` cookie answers for a browser. A plain one beside
            // it may be a sibling host's, put there to sign this person in as
            // somebody else, and Supabase is not asked whose a token is without
            // spending it.
            const { token: presented } = await presentedRefreshToken(c, parsed, cookieConfig, async () => null);

            if (!presented) {
                if (parsed.probe === true) return c.body(null, 204);
                throw ApiError.unauthenticated("No refresh token presented", "NO_SESSION");
            }

            const response = await callGoTrue("/auth/v1/token?grant_type=refresh_token", {
                method: "POST",
                body: JSON.stringify({ refresh_token: presented })
            });

            if (!response.ok) {
                if (response.status === 429) {
                    throw new ApiError(429, "RATE_LIMITED", "Too many token refresh requests. Please wait and try again.");
                }
                if (response.status >= 500) {
                    throw upstreamUnavailable();
                }
                if (!(await isRefusalByAuth(response))) throw refusedByGateway(response.status);
                clearRefreshCookie(c, cookieConfig);
                throw ApiError.unauthorized("Invalid or expired refresh token", "INVALID_TOKEN");
            }

            const { payload, refreshToken } = await parseTokenSession(response, "refresh", c.req.raw);
            return c.json(redactRefreshToken(payload, c, refreshToken, cookieConfig));
        });

        /** End the session of an access token at Supabase. `false`: Supabase does not take the token. */
        async function endSession(accessToken: string): Promise<boolean> {
            const response = await callGoTrue("/auth/v1/logout?scope=local", {
                method: "POST",
                headers: { Authorization: `Bearer ${accessToken}` }
            });
            if (response.ok) return true;
            if (!(await isRefusalByAuth(response))) throw signOutUnconfirmed();
            return false;
        }

        router.post("/logout", rateLimitSession, async (c) => {
            const rawBody: unknown = await c.req.json().catch(() => ({}));
            const parsed = parseJsonBody(refreshBodySchema, rawBody);
            const bearer = extractBearerToken(c.req.header("authorization"));
            if (!bearer || !(await endSession(bearer))) {
                // No access token, or one that has run out: the refresh token
                // still opens the session, so it is what ends it.
                for (const refreshToken of readRefreshTokens(c, parsed, cookieConfig)) {
                    const response = await callGoTrue("/auth/v1/token?grant_type=refresh_token", {
                        method: "POST",
                        body: JSON.stringify({ refresh_token: refreshToken })
                    });
                    if (!response.ok) {
                        if (!(await isRefusalByAuth(response))) throw signOutUnconfirmed();
                        continue;
                    }
                    const body: unknown = await response.json().catch(() => null);
                    const accessToken = isRecord(body) ? readString(body, "access_token") : undefined;
                    if (!accessToken || !(await endSession(accessToken))) throw signOutUnconfirmed();
                }
            }
            clearRefreshCookie(c, cookieConfig);
            return c.json({ success: true, message: "Logged out successfully" });
        });

        router.get("/me", async (c) => {
            const user = await verifyRequest(c.req.raw);
            if (!user) {
                throw ApiError.unauthenticated("Not authenticated");
            }
            return c.json({
                user: {
                    ...buildUserPayload(user),
                    pendingEmail: null
                }
            });
        });

        if (passwordResetRedirectTo) {
            router.post("/forgot-password", rateLimitStrict, async (c) => {
                const rawBody: unknown = await c.req.json().catch(() => null);
                const { email } = parseJsonBody(forgotPasswordBodySchema, rawBody);
                const query = `?redirect_to=${encodeURIComponent(passwordResetRedirectTo)}`;
                const response = await callGoTrue(`/auth/v1/recover${query}`, {
                    method: "POST",
                    body: JSON.stringify({ email })
                });

                if (response.status === 429) {
                    throw new ApiError(429, "RATE_LIMITED", "Too many password reset attempts. Please wait and try again.");
                }
                if (response.status >= 500) {
                    throw upstreamUnavailable();
                }

                return c.json({
                    success: true,
                    message: "If an account exists for that email, a password reset link has been sent."
                });
            });
        }

        return router;
    }

    const normalizedTransformAuthResponse: AuthAdapter["transformAuthResponse"] = options.transformAuthResponse
        ? async (response, context) => options.transformAuthResponse!(response, context)
        : undefined;

    return {
        id: SUPABASE_AUTH_ADAPTER_ID,
        serviceKey,
        verifyRequest,
        verifyToken,
        userManagement: options.userManagement,
        transformAuthResponse: normalizedTransformAuthResponse,
        ...(anonKey ? { createAuthRoutes: () => createGoTrueRoutes(anonKey) } : {}),
        getCapabilities() {
            return capabilities;
        }
    };
}
