import { Hono } from "hono";
import { normalizeEmail } from "@corabase/common";
import { ApiError, errorHandler, isDatabaseUnreachable } from "../api/errors";
import { randomBytes, randomUUID } from "crypto";
import { generateSecureToken, hashToken } from "./admin-user-ops";
import type { AuthRepository, OAuthProvider, OAuthProviderProfile, CreateUserData, RefreshTokenInfo, UserData } from "./interfaces";
import { generateRefreshToken, hashRefreshToken, processJwtService, type AccessTokenPayload, type JwtService } from "./jwt";
import { extractBearerToken } from "./bearer-token";
import type { AuthHooks } from "./auth-hooks";
import { resolveAuthHooks } from "./auth-hooks";
import { hashPassword as builtinHashPassword, isBcryptHash, verifyPassword as builtinVerifyPassword } from "./password";
import { lastChance, sayWhenToComeBack } from "./imported-hash-check";
import { rateLimitAddress } from "./rate-limit-address";
import { createRequireAuth } from "./middleware";
import { assertNotEndedMeanwhile, cancelEmailChange, judgeAccessToken, rehashUserPassword, replaceUserPassword } from "./token-revocation";
import { EmailService, EmailConfig, resolveEmailLinkBase } from "../email";
import { getPasswordResetTemplate, getEmailVerificationTemplate, getWelcomeEmailTemplate, resolveEmailBranding } from "../email/templates";
import { HonoEnv } from "../api/types";
import {
    RECIPIENT_ROUTE_FLOOR_MS,
    captureRecipientEmail,
    createRateLimiter,
    defaultAuthLimiter,
    notBefore,
    recipientEmailLimiter,
    recipientEmailTotalLimiter,
    strictAuthLimiter,
    verificationEmailLimiter, requestClientAddress, type AuthLimiters } from "./rate-limiter";
import { buildCaptchaMiddlewares, type CaptchaConfig } from "./captcha";
import { z } from "zod";
import { logger } from "../utils/logger";
import { mountMfaRoutes } from "./mfa-routes";
import { assertMfaSatisfied } from "./mfa-gate";
import { mountSessionRoutes } from "./session-routes";
import { mountMagicLinkRoutes } from "./magic-link-routes";
import { mountPlatformSignInRoutes, type PlatformSignInConfig } from "./platform-signin-routes";
import { mountOtpRoutes } from "./otp-routes";
import { mountDeviceLoginRoutes, type DeviceLoginRoutesConfig } from "./device-login-routes";
import { isBootstrapWindowOpen, isOnlyUser, isSteadyStateRegistrationOpen, isUserTableEmpty, SETUP_REQUIRED_MESSAGE } from "./registration-policy";
import { decideOAuthAutoLink, isRedirectUriAllowed } from "./oauth-signin-policy";
import { apiKeysOf, confirmAddressOwnership, identityProfileData, identityVouchesForAddress } from "./address-ownership";
import type { AuthResponsePayload, TableDescriptor, TransformAuthResponseContext } from "@corabase/types";
import { ADMIN_ROLE, isAdminScope, isReservedUserId, parseScope } from "@corabase/types";
import { processAccessControl, type AccessControl } from "./access";
import type { Context, MiddlewareHandler } from "hono";
import { presentedRefreshToken, redactRefreshToken, clearRefreshCookie, refuseForgedSignIn } from "./cookie-utils";
import { isDeliverableAddress } from "./deliverable-address";
import { livePendingEmail, mountEmailChangeRoutes } from "./email-change-routes";
import { servedMetadata } from "./served-metadata";
import { createAccountProof, RECENT_SIGN_IN_MS } from "./reauthentication";

export { isDeliverableAddress };

/**
 * Shared configuration for auth and admin route factories.
 */
export interface AuthModuleConfig {
    authRepo: AuthRepository;
    /**
     * The backend these routes sign sessions for: its JWT keys and token
     * lifetimes. The process default when omitted — the one `configureJwt`
     * sets.
     */
    jwt?: JwtService;
    /** The backend's auth limiters, counting in its own store. The process default's set when omitted. */
    limiters?: AuthLimiters;
    /**
     * The backend's access model — what the default role may hold is checked
     * against it. The process default when omitted.
     */
    access?: AccessControl;
    /**
     * Bot protection. Off unless `enabled`.
     *
     * Rate limiting bounds one caller; a botnet of a thousand addresses sending
     * one request each never touches a per-IP window, and `/register` and
     * `/forgot-password` both send mail. See `captcha.ts`.
     */
    captcha?: CaptchaConfig;
    emailService?: EmailService;
    emailConfig?: EmailConfig;
    /** Allow new user registration (default: false). */
    allowRegistration?: boolean;
    /** Expose the authenticated email→minimal-profile lookup route (default: false). */
    allowUserLookup?: boolean;
    /** Default role ID to assign to new users (default: none). Must NOT be "admin". */
    defaultRole?: string;
    /** Dynamic fallback default role (e.g. a role marked `isDefault` in `cora.roles`). */
    resolveDefaultRole?: () => string | undefined;
    /** Optional array of OAuth providers */
    oauthProviders?: OAuthProvider<unknown>[];
    /**
     * Redirect URIs the OAuth routes will accept, for every provider.
     *
     * Left unset, the only check is the provider's own registered-URI match,
     * which authorises every URI registered on that OAuth client. Compared on
     * origin plus path; query and fragment are ignored, as is a trailing slash.
     */
    allowedRedirectUris?: string[];
    /** When true, blocks all self-registration regardless of `allowRegistration`. */
    disableSelfRegistration?: boolean;
    /**
     * Opt-in: allow `POST /auth/anonymous` to mint a user without credentials.
     *
     * Off by default. See {@link isAnonymousAuthOpen} for why this is opt-in
     * rather than opt-out, and why `disableSelfRegistration` overrides it.
     */
    allowAnonymous?: boolean;
    /**
     * Auth hooks for customizing password hashing, credential
     * verification, lifecycle hooks, etc.
     */
    authHooks?: AuthHooks;
    /** Enable magic link (passwordless email) login. Requires email service. */
    enableMagicLink?: boolean;
    /**
     * Enable email one-time codes: `POST /auth/otp` and `/auth/otp/verify`.
     * Requires email to be configured, as magic link does.
     */
    enableEmailOtp?: boolean;
    /**
     * Device sign-in: `POST /auth/device` and the routes that poll, describe,
     * approve and deny it, for a terminal that signs in through a browser.
     * Off when absent. See `device-login-routes.ts`.
     */
    deviceLogin?: DeviceLoginRoutesConfig;
    /**
     * The platform's sign-in door, `POST /auth/platform-signin`: a project
     * owner arriving from the platform's console with a short-lived token is
     * signed in as `admin`. Off when absent — every self-hosted backend. See
     * `platform-signin-routes.ts`.
     */
    platformSignIn?: PlatformSignInConfig;
    /**
     * The users table, whose column rules say what `user.metadata` may carry
     * (`servedMetadata`). A function, because a live schema edit replaces it.
     */
    usersTable?: () => TableDescriptor | undefined;
    /**
     * Opt-in httpOnly cookie mode for refresh tokens.
     *
     * When set, the refresh token is delivered as an `httpOnly`, `Secure`,
     * `SameSite` cookie instead of in the JSON response body. This
     * prevents XSS from stealing the long-lived refresh token.
     *
     * The access token remains in the JSON body so the client can use it
     * in `Authorization: Bearer` headers for API calls.
     *
     * **Requires** `credentials: "include"` on client-side fetch calls to
     * auth endpoints, and CORS must allow credentials (no `origin: "*"`).
     */
    cookieAuth?: CookieAuthConfig;
    /**
     * How long a refresh token stays usable after it has been rotated away,
     * in seconds. Default 10, matching GoTrue's `refresh_token_reuse_interval`.
     *
     * Rotation is only safe if the client is guaranteed to receive the
     * replacement, and no network guarantees that. A pod rolls mid-response, a
     * laptop suspends, a second tab boots at the same instant — and the client
     * is left holding a token the database has moved past. Within this window
     * that client is handed a fresh token of the same session instead of a
     * 401, which is the difference between a hiccup and being silently signed
     * out of an app you were using.
     *
     * Widen it if your clients are flaky or your deploys are long; the cost is
     * how long a captured token stays useful to someone who copied it.
     */
    refreshTokenReuseIntervalSeconds?: number;
    /**
     * Let a magic-link or email-code request for an address with no account
     * create one (no password, unverified until the link or code is used),
     * while registration is open. Off by default. See `passwordless-signup.ts`.
     */
    magicLinkCreatesUsers?: boolean;
    /**
     * What a refresh token presented after its reuse window does to its
     * session. See `CorabaseAuthConfig.refreshTokenReuse`. Default `"reject"`.
     */
    refreshTokenReuse?: RefreshTokenReusePolicy;
    /**
     * Refuse password sign-in until the account's address is verified, and
     * register confirm-first: `POST /auth/register` answers the same "check
     * your inbox" whether or not the address already has an account, and
     * signs nobody in. Off by default. Needs email; the boot refuses it
     * without. See `CorabaseAuthConfig.requireEmailVerification`.
     */
    requireEmailVerification?: boolean;
}


/** What a refresh token replayed after its reuse window does to its session. */
export type RefreshTokenReusePolicy = "reject" | "revoke-session";
const REFRESH_TOKEN_REUSE_POLICIES: readonly RefreshTokenReusePolicy[] = ["reject", "revoke-session"];

/** How long an email-verification link stays usable. */
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Configuration for httpOnly refresh-token cookies.
 */
export interface CookieAuthConfig {
    /**
     * Cookie name (default: "__rb_refresh"). Unless `domain` is set or `secure`
     * is `false`, the token is also set, and trusted first, in a cookie of this
     * name behind `__Host-`, which no other host can set (default:
     * "__Host-corabase_refresh").
     */
    cookieName?: string;
    /**
     * Cookie domain. Omit to use the current domain. With one set, every app on
     * a host under it can replace the cookie: trust them all.
     */
    domain?: string;
    /** Cookie path (default: "/"). */
    path?: string;
    /** SameSite attribute (default: "Lax"). */
    sameSite?: "Strict" | "Lax" | "None";
    /**
     * The Secure flag. Defaults to `true`, and `false` is the only way off —
     * see `AUTH_COOKIE_SECURE`. It used to be inferred from the request
     * protocol, which reads `http` behind any TLS-terminating proxy, so a
     * months-lived credential travelled in cleartext in the commonest
     * production topology. Set it `false` only for a deployment genuinely
     * served over plain http.
     */
    secure?: boolean;
}

/**
 * Build the standard auth response, with the access token's expiry as `jwt` —
 * the backend that minted it — reckons it.
 */
function buildAuthResponseWith(
    jwt: JwtService,
    usersTable: TableDescriptor | undefined,
    user: { id: string; email: string; displayName?: string | null; photoUrl?: string | null; emailVerified?: boolean; isAnonymous?: boolean; metadata?: Record<string, unknown> | null },
    roleIds: string[],
    accessToken: string,
    refreshToken: string,
    providerId: string
): AuthResponsePayload {
    return {
        user: {
            uid: user.id,
            email: user.email,
            displayName: user.displayName ?? null,
            photoURL: user.photoUrl ?? null,
            providerId,
            isAnonymous: user.isAnonymous ?? false,
            emailVerified: user.emailVerified ?? false,
            roles: roleIds,
            metadata: servedMetadata(user, roleIds, usersTable)
        },
        tokens: {
            accessToken,
            refreshToken,
            accessTokenExpiresAt: jwt.getAccessTokenExpiry()
        }
    };
}


/**
 * What {@link CreateSessionAndTokens} is told about the sign-in it opens.
 *
 * `method` is what `providerId` says for the session from now on — stored on
 * its refresh token and carried across every rotation — so each door names
 * its own rather than leaving it to a default.
 */
export interface SessionOptions {
    /** `"password"`, `"anonymous"`, `"magic-link"`, `"otp"`, `"mfa"` or a provider id. */
    method: string;
    /** Only for the route that has just seen the second factor. */
    skipMfaGate?: boolean;
    aal?: "aal1" | "aal2";
    /**
     * Throws the door's refusal when what it accepted would no longer be:
     * the password replaced, or every session ended, since it was judged.
     * Asked once the session is stored, which it then takes back. Left out
     * where nothing that ends sessions also voids the credential: a provider's
     * own sign-in, an account made by this request.
     */
    stillAccepted?: () => Promise<void>;
}

/** Mint a session, as every sign-in door does. See `createSessionAndTokens`. */
export type CreateSessionAndTokens = (
    uid: string,
    userAgent: string,
    ipAddress: string,
    options: SessionOptions
) => Promise<{ roleIds: string[]; accessToken: string; refreshToken: string }>;

/**
 * Get password reset token expiry (1 hour from now)
 */
function getPasswordResetExpiry(): Date {
    return new Date(Date.now() + 60 * 60 * 1000); // 1 hour
}

/** The token `/auth/link/:provider/start` answers with: who may link what, from which session. */
interface LinkProofClaims {
    uid: string;
    sid?: string;
    provider: string;
}
const LINK_PROOF_PURPOSE = "link-provider";
/** As long as a recent sign-in counts: a round trip to a provider, its own second factor included. */
const LINK_PROOF_TTL_SECONDS = RECENT_SIGN_IN_MS / 1000;

/** The body of `/auth/link/:provider`: its `linkProof`, and the provider's own payload, whose schema may be strict. */
function splitLinkProof(body: unknown): { linkProof?: string; signIn: unknown } {
    if (typeof body !== "object" || body === null || !("linkProof" in body)) return { signIn: body };
    const { linkProof, ...signIn } = body;
    return { linkProof: typeof linkProof === "string" ? linkProof : undefined, signIn };
}

export function createAuthRoutes(config: AuthModuleConfig): Hono<HonoEnv> {
    // Refused at boot, by name: a misspelt policy would otherwise be the
    // default one, silently, which is the opposite of what was asked for.
    if (config.refreshTokenReuse !== undefined && !REFRESH_TOKEN_REUSE_POLICIES.includes(config.refreshTokenReuse)) {
        throw new Error(
            `auth.refreshTokenReuse is "${String(config.refreshTokenReuse)}"; it must be one of ` +
            `${REFRESH_TOKEN_REUSE_POLICIES.map(p => `"${p}"`).join(", ")}.`
        );
    }
    if (config.refreshTokenReuseIntervalSeconds !== undefined
        && !(Number.isFinite(config.refreshTokenReuseIntervalSeconds) && config.refreshTokenReuseIntervalSeconds >= 0)) {
        throw new Error(`auth.refreshTokenReuseIntervalSeconds is ${String(config.refreshTokenReuseIntervalSeconds)}; give a number of seconds, 0 or more.`);
    }
    // Every registrant gets the default role, so it may carry nothing a
    // stranger should hold: not `admin`, and no declared role with an
    // admin-plane scope — from `users:write`, real `admin` is one edit away.
    // Whose keys sign, whose limits count, whose roles are judged: the
    // backend's own, or the process default's for a router built outside one.
    const jwt = config.jwt ?? processJwtService;
    const access = config.access ?? processAccessControl;
    const limiters: AuthLimiters = config.limiters ?? {
        default: defaultAuthLimiter,
        strict: strictAuthLimiter,
        recipientEmail: recipientEmailLimiter,
        verificationEmail: verificationEmailLimiter,
        named: createRateLimiter
    };
    const recipientEmailTotal = recipientEmailTotalLimiter(limiters);
    const buildAuthResponse = (
        user: Parameters<typeof buildAuthResponseWith>[2],
        roleIds: string[],
        accessToken: string,
        refreshToken: string,
        providerId: string
    ): AuthResponsePayload => buildAuthResponseWith(jwt, config.usersTable?.(), user, roleIds, accessToken, refreshToken, providerId);

    if (config.defaultRole) {
        const declared = access.model.roles;
        const adminPlane = config.defaultRole === ADMIN_ROLE
            ? ["every scope"]
            : Object.prototype.hasOwnProperty.call(declared, config.defaultRole)
                ? declared[config.defaultRole].scopes.filter(scope => isAdminScope(parseScope(scope)?.scope ?? ""))
                : [];
        if (adminPlane.length > 0) {
            throw new Error(
                `CRITICAL SECURITY ERROR: defaultRole cannot be '${config.defaultRole}': every registrant would hold ` +
                `${adminPlane.join(", ")}. Give the default role no admin-plane scopes, and use the ` +
                "POST /admin/bootstrap endpoint to promote the initial administrator."
            );
        }
    }

    // Built here rather than per request: `resolveCaptchaVerifier` throws on a
    // configuration that is enabled but unusable, and that has to fail the boot.
    // A challenge that silently is not there is the one failure mode this
    // feature cannot have.
    const captcha = buildCaptchaMiddlewares(config.captcha);

    const router = new Hono<HonoEnv>();

    // Attach Corabase error handler to ensure ApiError exceptions are correctly
    // formatted instead of caught by Hono's default error handler.
    // Hono's onError does NOT propagate from parent to child routers.
    router.onError((error, c) => {
        sayWhenToComeBack(error, c);
        return errorHandler(error, c);
    });
    router.use("*", refuseForgedSignIn(config.cookieAuth));

    const authRepo = config.authRepo;

    /**
     * `requireAuth`, plus the question of whether the session still exists.
     *
     * Plain `requireAuth` verifies the signature and the expiry and stops
     * there, so an access token stays good for its full hour after the account
     * behind it has signed out everywhere or reset its password — the
     * revocation watermark those write is checked on the data plane and was not
     * checked here. On the three self-service routes below that mattered
     * disproportionately: `/link/<provider>` attaches an OAuth identity to the
     * account, so a stolen token could be turned into a permanent way back in
     * AFTER the victim had done the one thing that is supposed to end it.
     */
    const requireLiveSession = createRequireAuth({ revocationRepo: authRepo });
    const { emailService, emailConfig, allowRegistration = false } = config;
    const ops = resolveAuthHooks(config.authHooks);
    // What a stolen session has to show before it is given anything that
    // outlives it, and the one count of guesses at the current password.
    const proof = createAccountProof({ authRepo, hooks: config.authHooks, limiters });

    /**
     * An account imported with another system's bcrypt hash
     * (`POST /admin/users/import`, `passwordHashAlgorithm: "bcrypt"`) gets
     * Corabase's own scrypt hash the first time its password is proven, so the
     * bcrypt path, and bcryptjs, are each account's once.
     *
     * Only when both password hooks are the built-in ones: a project with its
     * own `hashPassword` may not write a hash the built-in verifier reads, and
     * one with its own `verifyPassword` decides for itself what it accepts.
     *
     * `rehashUserPassword` and not `replaceUserPassword`: the password is the
     * one the holder just typed, so nothing about who may sign in changes, and
     * ending the account's other sessions would be wrong. A failure is logged
     * and the sign-in goes on: the bcrypt hash still works, and the next
     * sign-in tries again. A hash that changed meanwhile is left alone.
     */
    async function upgradeImportedPasswordHash(uid: string, storedHash: string, password: string): Promise<void> {
        if (ops.hashPassword !== builtinHashPassword || ops.verifyPassword !== builtinVerifyPassword) return;
        if (!isBcryptHash(storedHash)) return;
        try {
            if (!(await rehashUserPassword(authRepo, uid, storedHash, await builtinHashPassword(password)))) return;
            logger.info("[Security Audit] Imported password hash upgraded", { eventType: "auth.password.rehashed", uid, from: "bcrypt" });
        } catch (error) {
            logger.warn("Could not upgrade an imported password hash; the account keeps signing in with it", {
                uid,
                error: error instanceof Error ? error.message : error
            });
        }
    }

    /**
     * `stillAccepted` for a door that took the account's password: refuses, with
     * the door's own `refusal`, when the password was replaced since. The hash
     * alone may have changed, by another sign-in that upgraded an imported one,
     * so a different one is asked about the password itself. A repository
     * whose `getUserById` leaves the hash out says nothing either way, and an
     * account gone by now is refused by what judges its tokens.
     */
    function passwordStillAccepted(uid: string, judgedHash: string, password: string, refusal: () => ApiError): () => Promise<void> {
        return async () => {
            const stored = (await authRepo.getUserById(uid))?.passwordHash;
            if (stored === undefined || stored === judgedHash) return;
            if (stored && await ops.verifyPassword(password, stored)) return;
            throw refusal();
        };
    }

    /** How long ago a refresh token was superseded, or null when it was not. */
    function supersededForMs(token: RefreshTokenInfo): number | null {
        if (!token.rotatedAt) return null;
        return token.rotatedForMs ?? Date.now() - new Date(token.rotatedAt).getTime();
    }

    /**
     * Apply the `transformAuthResponse` hook if provided.
     *
     * An app may use it to take something out of the answer, so an answer it
     * failed on is never served: the request is refused. The session a sign-in
     * has just stored is ended with it, as nobody holds its tokens. A refresh
     * asks the hook before it stores anything, and has nothing to end.
     *
     * An `ApiError` is the hook's own answer. Any other error is a fault, its
     * status included: a 401 from a service the hook calls would sign the
     * person out. `refusal` is what the person is then told, for a request that
     * has done something which trying it again would not do.
     */
    async function applyTransformHook(
        response: AuthResponsePayload,
        method: TransformAuthResponseContext["method"],
        request: Request,
        uid: string,
        refusal = "Could not complete the sign-in. Please try again."
    ): Promise<AuthResponsePayload> {
        if (!ops.transformAuthResponse) return response;
        // Read first: the hook may change the object it is handed.
        const { refreshToken } = response.tokens;
        try {
            const transformed = await ops.transformAuthResponse(response, { uid, method, request });
            if (!isAuthResponse(transformed)) {
                throw new Error("the hook returned no auth response: an object with `tokens.accessToken` is expected");
            }
            return transformed;
        } catch (err) {
            logger.error("[AuthHooks] transformAuthResponse error", {
                error: err instanceof Error ? err.message : err
            });
            if (method !== "refresh") {
                await authRepo.deleteRefreshToken(await hashRefreshToken(refreshToken)).catch((error: unknown) => {
                    logger.error("[Auth] Could not end the session of a refused sign-in", { uid, error });
                });
            }
            throw err instanceof ApiError ? err : ApiError.internal(refusal);
        }
    }

    /** Whether what a hook returned is an answer a client can sign in with. */
    function isAuthResponse(value: unknown): boolean {
        if (typeof value !== "object" || value === null || !("tokens" in value)) return false;
        const { tokens } = value;
        return typeof tokens === "object" && tokens !== null
            && "accessToken" in tokens && typeof tokens.accessToken === "string" && tokens.accessToken !== "";
    }

    // ── Zod input schemas ──────────────────────────────────────────────
    const registerSchema = z.object({
        email: z.string().email("Invalid email address").max(255),
        password: z.string().min(1, "Password is required").max(128),
        displayName: z.string().max(255).optional()
    });
    const loginSchema = z.object({
        email: z.string().email("Invalid email address").max(255),
        password: z.string().min(1, "Password is required").max(128)
    });
    const forgotPasswordSchema = z.object({
        email: z.string().email("Invalid email address").max(255)
    });
    const resetPasswordSchema = z.object({
        token: z.string().min(1, "Token is required"),
        password: z.string().min(1, "Password is required").max(128)
    });
    const verifyEmailSchema = z.object({
        token: z.string().min(1, "Token is required"),
        password: z.string().min(1).max(128).optional(),
        removeUnproven: z.boolean().optional()
    });
    const changePasswordSchema = z.object({
        oldPassword: z.string().min(1, "Old password is required").max(128),
        newPassword: z.string().min(1, "New password is required").max(128)
    });
    const refreshSchema = z.object({
        // Always optional. The token may arrive in the body or, under cookieAuth,
        // in an httpOnly cookie, so "is a token present" cannot be decided at the
        // schema — `readRefreshToken` decides it, and the handler answers a
        // missing one with 401 NO_SESSION. Making the body field required in
        // non-cookie mode meant an anonymous visitor (who sends no body) got a
        // 400 INVALID_INPUT logged at warn on every page load, when the honest
        // answer is simply "not signed in".
        //
        // And no `.min(1)`: an empty string is how this server's own cookie-mode
        // responses spell "the cookie has it", so a client echoing `""` back is
        // presenting no body token, not a malformed one. Refusing it here
        // answered 400 before `readRefreshToken` could read the cookie, which
        // broke every in-tab refresh under cookieAuth; it now treats `""` as
        // absent, wherever it comes from.
        refreshToken: z.string().optional(),
        // The client's load-time question, "is anyone signed in here?". In
        // cookie mode the page cannot read the cookie, so it asks on every
        // load, and for a visitor with no session the honest answer is "no",
        // not a refusal: see the handler. A body field rather than a header,
        // so the request needs nothing a CORS `allowHeaders` list must name,
        // and a server that predates it ignores it and answers 401 as before.
        probe: z.boolean().optional()
    });
    // `logoutSchema` and `updateProfileSchema` were declared here and used by
    // nothing: `/auth/logout` and `PATCH /auth/me` live in `session-routes.ts`,
    // which declares its own and applies them. Two copies of a validation rule,
    // one of them unreachable, is a rule that will be tightened in the wrong
    // file some day.

    /** Parse a Zod schema against the request body, throwing ApiError on failure */
    function parseBody<T>(schema: z.ZodSchema<T>, body: unknown): T {
        const result = schema.safeParse(body);
        if (!result.success) {
            const messages = result.error.issues.map(e => `${e.path.join(".")}: ${e.message}`).join(". ");
            throw ApiError.badRequest(messages, "INVALID_INPUT");
        }
        return result.data;
    }

    /**
     * Check if email service is configured
     */
    function isEmailConfigured(): boolean {
        return !!(emailService && emailService.isConfigured());
    }

    /**
     * Whether registration is open without consulting the user table.
     *
     * The rule lives in `registration-policy.ts` and is shared with both config
     * endpoints, so what this route enforces and what they advertise cannot
     * drift apart — which is exactly how the empty-database dead end happened.
     *
     * `false` here does not mean "refuse": it means the answer depends on
     * whether the table is empty, which `POST /auth/register` checks only at
     * that point, because it serves anonymous callers and a count per rejected
     * attempt is a free hit on the database.
     */
    function isRegistrationAllowed(): boolean {
        return isSteadyStateRegistrationOpen({
            disableSelfRegistration: config.disableSelfRegistration,
            allowRegistration
        });
    }

    /**
     * Send welcome email to a newly registered user (fire-and-forget).
     */
    function sendWelcomeEmail(user: { email: string; displayName?: string | null }) {
        // An X account's placeholder address reaches nobody.
        if (!isEmailConfigured() || !isDeliverableAddress(user.email)) return;
        const { appName, logoUrl } = resolveEmailBranding(emailConfig);
        const loginUrl = resolveEmailLinkBase(emailConfig, "resetPassword"); // reuse base URL → the login / app page
        const templateFn = emailConfig?.templates?.welcomeEmail;
        const emailContent = templateFn
            ? templateFn(user, appName)
            // The app's own address. `<base>/app` is a route no frontend has —
            // the CMS answered it with its not-found page, after sign-in —
            // and it was the button in every self-registered user's first mail.
            : getWelcomeEmailTemplate(user, appName, loginUrl || undefined, logoUrl);

        emailService!.send({
            to: user.email,
            subject: emailContent.subject,
            html: emailContent.html,
            text: emailContent.text
        }).catch(err => {
            logger.error("Failed to send welcome email", { error: err instanceof Error ? err.message : err });
        });
    }

    /**
     * Mail a verification link for `user`'s address, and record its token.
     *
     * Sent at registration as well as on request, so a self-registered
     * account proves its address on its owner's terms — and keeps the
     * password its owner chose, which a later first proof by link or code
     * would otherwise have to remove (see `confirmAddressOwnership`).
     * Returns whether a mail was handed to the email service.
     */
    async function sendVerificationMail(user: { id: string; email: string; displayName?: string | null }): Promise<boolean> {
        if (!isEmailConfigured() || !isDeliverableAddress(user.email)) return false;
        const token = generateSecureToken();
        await authRepo.setVerificationToken(user.id, hashToken(token));
        return mailVerificationLink(user, token);
    }

    /** Mail the link that verifies `recipient.email` with `token`, which the caller has stored. */
    async function mailVerificationLink(recipient: { email: string; displayName?: string | null }, token: string): Promise<boolean> {
        if (!isEmailConfigured() || !isDeliverableAddress(recipient.email)) return false;
        // `verifyEmailUrl` is set by no boot path, so this used to be `""` — a
        // relative href, dead in every mail client. The resolver falls back to
        // the reset base, and `createEmailService` refuses to boot when neither
        // is absolute.
        const baseUrl = resolveEmailLinkBase(emailConfig, "verifyEmail");
        const verifyUrl = `${baseUrl}/verify-email?token=${token}`;
        const { appName, logoUrl } = resolveEmailBranding(emailConfig);
        const templateFn = emailConfig?.templates?.emailVerification;
        const emailContent = templateFn
            ? templateFn(verifyUrl, { email: recipient.email, displayName: recipient.displayName })
            : getEmailVerificationTemplate(verifyUrl, { email: recipient.email, displayName: recipient.displayName }, appName, logoUrl);
        await emailService!.send({
            to: recipient.email,
            subject: emailContent.subject,
            html: emailContent.html,
            text: emailContent.text
        });
        return true;
    }

    /** {@link sendVerificationMail}, not awaited: a failure is logged, never answered. */
    function sendVerificationMailInBackground(user: { id: string; email: string; displayName?: string | null }): void {
        sendVerificationMail(user).catch((err: unknown) => {
            logger.error("Failed to send verification email", { error: err instanceof Error ? err.message : err });
        });
    }

    /**
     * Mail an account that never confirmed its link again, in the background,
     * and not more than once a minute: each link voids the one before it, which
     * may be the one being opened.
     */
    function mailConfirmationAgain(user: UserData): void {
        const lastSent = user.emailVerificationSentAt?.getTime() ?? 0;
        if (Date.now() - lastSent > 60_000) sendVerificationMailInBackground(user);
    }

    /**
     * In front of a registration: its captcha, and, where it is confirm-first
     * and so mails an address nobody has to own, the limits the reset and
     * magic-link routes have.
     */
    const registrationCaptcha = captcha.register ? [captcha.register] : [];
    const registrationGuards: MiddlewareHandler<HonoEnv>[] = config.requireEmailVerification
        ? [captureRecipientEmail, limiters.recipientEmail, ...registrationCaptcha, recipientEmailTotal]
        : registrationCaptcha;

    /**
     * What a confirm-first registration answers, whether or not the address
     * has an account, held to the same floor as every route that mails an
     * address, so neither the words nor the time say which. One function for
     * `/register` and `/anonymous/link`, so that the two cannot differ.
     */
    function answerConfirmFirst(c: Context<HonoEnv>, startedAt: number): Promise<Response> {
        return notBefore(startedAt, RECIPIENT_ROUTE_FLOOR_MS, c.json({
            success: true,
            confirmationRequired: true,
            message: "Check your inbox: follow the link we sent to confirm your address, then sign in."
        }));
    }

    /**
     * A hash of nothing anyone knows, made with this deployment's own
     * `hashPassword`, so verifying against it costs what verifying a real
     * password costs. Made once, on first use.
     */
    let dummyHash: Promise<string> | undefined;
    function dummyPasswordHash(): Promise<string> {
        dummyHash ??= ops.hashPassword(randomBytes(24).toString("hex"));
        return dummyHash;
    }

    /**
     * Helper to generate and store session tokens.
     *
     * Every route that signs somebody in comes through here — password login,
     * register, each OAuth provider, magic link, anonymous and anonymous-link —
     * which is why the second-factor gate is *inside* it rather than repeated at
     * each call site. An account with a verified factor gets no session from
     * this function at all: it throws `MFA_REQUIRED`, and the only thing that
     * mints a session for that user is `POST /auth/mfa/challenge/verify`.
     *
     * `skipMfaGate` exists for exactly one caller: the challenge-verify route
     * itself, which has just seen the second factor and mints at `aal2`.
     */
    async function createSessionAndTokens(
        uid: string,
        userAgent: string,
        ipAddress: string,
        options: SessionOptions
    ) {
        if (!options.skipMfaGate) {
            try {
                await assertMfaSatisfied(authRepo, uid, jwt);
            } catch (error) {
                // The refusal carries a token that stands for the first factor.
                await options.stillAccepted?.();
                throw error;
            }
        }
        const aal = options.aal ?? "aal1";
        const roleIds = await authRepo.getUserRoleIds(uid);

        // Is this session a GUEST — anonymous sign-in rather than an account?
        //
        // It goes into the token because everything that needs it downstream
        // has no database: the RLS identity carries it into
        // `cora.is_anonymous()`, and the WebSocket path has only the token.
        // Read once here rather than per request.
        //
        // The lookup below already happens whenever a custom-claims hook is
        // configured; this is the same read, hoisted so it happens either way.
        const sessionUser = await authRepo.getUserById(uid);
        const isAnonymous = sessionUser?.isAnonymous === true;
        // Every door that signs somebody in comes through here, so a disabled
        // account is refused on all of them at once.
        if (sessionUser?.disabled) {
            throw ApiError.forbidden("This account has been disabled. Contact an administrator.", "ACCOUNT_DISABLED");
        }

        // Allow customization of access token claims via hook
        let customClaims: Record<string, unknown> | undefined;
        if (ops.customizeAccessToken) {
            const user = sessionUser;
            if (user) {
                const defaultClaims: Record<string, unknown> = { uid,
roles: roleIds,
aal };
                customClaims = await ops.customizeAccessToken(defaultClaims, user);
            }
        }

        // A sign-in opens a session; every token later rotated out of it
        // inherits this id and start time. `startedAt` is what
        // `tokens_valid_after` is judged against, so it must NOT advance on
        // rotation — otherwise a session could stay one step ahead of a
        // revocation forever simply by refreshing. The access token carries
        // the id too (`sid`), so signing this one device out reaches it.
        const sessionId = randomUUID();
        const accessToken = await jwt.generateAccessToken(uid, roleIds, aal, customClaims, isAnonymous, sessionId);
        const refreshToken = generateRefreshToken();
        const refreshTokenHash = await hashRefreshToken(refreshToken);

        await authRepo.createRefreshToken(
            uid,
            refreshTokenHash,
            jwt.getRefreshTokenExpiry(),
            userAgent,
            ipAddress,
            { id: sessionId, startedAt: new Date(), startsNow: true, aal, method: options.method }
        );
        // After the row is stored, not before: whatever ends the account's
        // sessions from here on finds it.
        try {
            await options.stillAccepted?.();
        } catch (error) {
            await authRepo.deleteRefreshToken(refreshTokenHash);
            throw error;
        }

        return { roleIds,
accessToken,
refreshToken };
    }

    /**
     * POST /auth/register
     * Create a new account with email/password
     */
    router.post("/register", limiters.default, ...registrationGuards, async (c) => {
        const startedAt = Date.now();
        const { email, password, displayName } = parseBody(registerSchema, await c.req.json());

        // Hard kill switch — blocks registration regardless of allowRegistration,
        // including the empty-database bootstrap exception below.
        if (config.disableSelfRegistration) {
            throw ApiError.forbidden("Registration is disabled", "REGISTRATION_DISABLED");
        }

        // Bootstrap exception: an empty user table always admits the first
        // registration, even with `allowRegistration: false` — see
        // isRegistrationAllowed() for why refusing here is a dead end. The
        // moment one user exists the flag is enforced again.
        let bootstrapRegistration = false;
        if (!isRegistrationAllowed()) {
            // One id at most, on purpose: this runs for anonymous callers, and
            // anything that counts or lists the table would hand them a
            // full-table scan per rejected attempt.
            bootstrapRegistration = await isUserTableEmpty(authRepo);
            if (!bootstrapRegistration) {
                throw ApiError.forbidden("Registration is disabled", "REGISTRATION_DISABLED");
            }
            // An empty table admits the first registration because someone has
            // to become the admin — but only where that someone is the person
            // at the keyboard. In production the operator names the admin
            // instead (`isBootstrapWindowOpen`), so there is nothing to admit.
            if (!isBootstrapWindowOpen()) {
                throw ApiError.forbidden(SETUP_REQUIRED_MESSAGE, "SETUP_REQUIRED");
            }
        }

        // Validate password strength
        const passwordValidation = ops.validatePasswordStrength(password);
        if (!passwordValidation.valid) {
            throw ApiError.badRequest(passwordValidation.errors.join(". "), "WEAK_PASSWORD");
        }

        if (!config.requireEmailVerification && await authRepo.getUserByEmail(email)) {
            throw ApiError.conflict("Email already registered", "EMAIL_EXISTS");
        }

        // Confirm-first, everything that can refuse or take its time runs
        // before the address is looked up: the app's hook answers for an
        // address with an account as for one without, so its refusal does not
        // say which, and the floor on the answer starts after it.
        const passwordHash = await ops.hashPassword(password);
        let createData: import("./interfaces").CreateUserData = {
            email: normalizeEmail(email),
            passwordHash,
            displayName: displayName || undefined
        };
        if (ops.beforeUserCreate) {
            createData = await ops.beforeUserCreate(createData);
        }
        const judgedAt = ops.beforeUserCreate ? Date.now() : startedAt;
        if (config.requireEmailVerification) {
            // An existing account that never confirmed gets its link again —
            // the registrant whose first mail went missing — and its password
            // is not touched: whoever follows the link proves which password
            // they know.
            const existingUser = await authRepo.getUserByEmail(normalizeEmail(createData.email));
            if (existingUser) {
                if (!existingUser.emailVerified) mailConfirmationAgain(existingUser);
                return answerConfirmFirst(c, judgedAt);
            }
        }
        let user: UserData;
        try {
            user = await authRepo.createUser(createData);
        } catch (error) {
            // The same address, registered between the lookup and here. It has
            // an account now, and is answered like every address that has one.
            if (config.requireEmailVerification && await authRepo.getUserByEmail(normalizeEmail(createData.email))) {
                return answerConfirmFirst(c, judgedAt);
            }
            throw error;
        }

        // Auto-bootstrap: if this is the very first user in the system, promote to admin.
        // This avoids the chicken-and-egg problem where the first user has no permissions
        // and no way to access the bootstrap endpoint from the UI.
        const isFirstUser = await isOnlyUser(authRepo, user.id);

        if (bootstrapRegistration && !isFirstUser) {
            // Two registrations raced through the empty-table check. Only the
            // genuine first user may ride the bootstrap exception — the loser
            // would otherwise become a regular account created while
            // registration is disabled. Undo it and report the gate.
            await authRepo.deleteUser(user.id);
            throw ApiError.forbidden("Registration is disabled", "REGISTRATION_DISABLED");
        }

        // The bootstrap admin is the person at the keyboard of a development
        // server, signing up to its own admin panel: their address needs no
        // proof, and a "verify your address" mail for it is only noise in the
        // dev console. Every other account proves its address as below.
        const bootstrapAdmin = isFirstUser && isBootstrapWindowOpen();
        if (bootstrapAdmin) {
            await authRepo.setUserRoles(user.id, ["admin"]);
            if (!user.emailVerified) {
                // Everything on the account was put there by this request a
                // moment ago — the password included — so nothing is removed.
                await confirmAddressOwnership(authRepo, user, user.passwordHash ?? null, { apiKeys: apiKeysOf(c), everythingProven: true });
                user.emailVerified = true;
            }
        } else {
            if (isFirstUser) {
                // Registration was open, so the first account was created as an
                // ordinary one. The boot log already said how to get an admin.
                logger.warn("[Auth] First account registered in production without promotion; " +
                    "set CORABASE_ADMIN_EMAIL/CORABASE_ADMIN_PASSWORD or use the service key to assign admin.");
            }
            const roleToAssign = config.defaultRole ?? config.resolveDefaultRole?.();
            if (roleToAssign) {
                // Assign configured default role (never auto-assign admin via registration)
                await authRepo.assignDefaultRole(user.id, roleToAssign);
            }
        }

        // The address is proven by its owner from here, at registration, on
        // the owner's terms: followed while signed in, the link keeps the
        // password they just chose. Left for later, the first proof was a
        // magic link or an email code, which has to remove a password nobody
        // proved — the owner's own included.
        if (config.requireEmailVerification && !bootstrapAdmin) {
            // Confirm-first: no session until the address is proven.
            sendVerificationMailInBackground(user);
            // Not awaited: only an address without an account gets here, and
            // the time the hook takes would say so.
            Promise.resolve().then(() => ops.afterUserCreate?.(user)).catch((err: unknown) => {
                logger.error("[AuthHooks] afterUserCreate error", { error: err instanceof Error ? err.message : err });
            });
            return answerConfirmFirst(c, judgedAt);
        }

        const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
            user.id,
            c.req.header("user-agent") || "unknown",
            requestClientAddress(c),
            { method: "password" }
        );

        // Send welcome email (fire-and-forget, don't block registration)
        sendWelcomeEmail({ email: user.email,
displayName: user.displayName });
        if (!bootstrapAdmin) sendVerificationMailInBackground(user);

        // Fire afterUserCreate hook
        if (ops.afterUserCreate) {
            try {
                await ops.afterUserCreate(user);
            } catch (err) {
                logger.error("[AuthHooks] afterUserCreate error", { error: err instanceof Error ? err.message : err });
            }
        }

        // Fire onAuthenticated hook (fire-and-forget)
        if (ops.onAuthenticated) {
            ops.onAuthenticated(user, "register").catch(err => {
                logger.error("[AuthHooks] onAuthenticated error", { error: err instanceof Error ? err.message : err });
            });
        }

        const authResponse = buildAuthResponse(user, roleIds, accessToken, refreshToken, "password");
        const transformedResponse = await applyTransformHook(authResponse, "register", c.req.raw, user.id);
        const finalResponse = redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth);
        return c.json(finalResponse, 201);
    });

    /**
     * POST /auth/login
     * Login with email/password
     */
    router.post("/login", limiters.default, ...(captcha.login ? [captcha.login] : []), async (c) => {
        const { email, password } = parseBody(loginSchema, await c.req.json());

        // Call beforeLogin hook if provided (throw to reject)
        if (ops.beforeLogin) {
            await ops.beforeLogin(email, "login");
        }

        let user;
        const refusal = () => ApiError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
        let stillAccepted: (() => Promise<void>) | undefined;

        if (ops.verifyCredentials) {
            // Full credential verification override
            user = await ops.verifyCredentials(email, password, authRepo);
            if (!user) {
                throw ApiError.unauthorized("Invalid email or password", "INVALID_CREDENTIALS");
            }
        } else {
            // Default: email lookup + password hash verification
            user = await authRepo.getUserByEmail(email);
            // One key derivation whoever it is, so the time to answer does not
            // say whether the address has an account. Refusing before any hash
            // work answered an unknown address ~15× faster than a wrong
            // password, which is the question every other route that takes an
            // address is careful not to answer. An imported hash is checked
            // after it, and `lastChance` hides that it was. A project with its
            // own `verifyPassword` may keep bcrypt hashes for good: those are
            // its ordinary ones.
            const dummyHash = await dummyPasswordHash();
            const stored = user?.passwordHash;
            const imported = stored && isBcryptHash(stored) && ops.verifyPassword === builtinVerifyPassword ? stored : undefined;
            const derived = await ops.verifyPassword(password, stored && !imported ? stored : dummyHash);
            const matches = (derived && stored && !imported)
                || await lastChance(rateLimitAddress(requestClientAddress(c)), imported ? () => ops.verifyPassword(password, imported) : undefined);
            if (!user || !user.passwordHash || !matches) {
                if (user?.passwordHash) {
                    logger.warn("[Security Audit] Auth login failure", {
                        eventType: "auth.login.failure",
                        email,
                        uid: user.id
                    });
                }
                throw refusal();
            }
            await upgradeImportedPasswordHash(user.id, user.passwordHash, password);
            stillAccepted = passwordStillAccepted(user.id, user.passwordHash, password, refusal);
        }

        // Only after the password is proven, so the answer tells nobody but
        // its holder that the address is unconfirmed.
        if (config.requireEmailVerification && !user.emailVerified) {
            mailConfirmationAgain(user);
            // Not `EMAIL_NOT_VERIFIED`: that is the OAuth sign-in's refusal to
            // link onto an unverified account, and a login screen says
            // something else for it.
            throw ApiError.forbidden(
                "Confirm your email address first: follow the link we sent to it, then sign in.",
                "EMAIL_NOT_CONFIRMED"
            );
        }

        const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
            user.id,
            c.req.header("user-agent") || "unknown",
            requestClientAddress(c),
            { method: "password", stillAccepted }
        );

        // Fire onAuthenticated hook (fire-and-forget)
        if (ops.onAuthenticated) {
            ops.onAuthenticated(user, "login").catch(err => {
                logger.error("[AuthHooks] onAuthenticated error", { error: err instanceof Error ? err.message : err });
            });
        }

        logger.info("[Security Audit] Auth login success", {
            eventType: "auth.login.success",
            uid: user.id,
            email
        });

        const authResponse = buildAuthResponse(user, roleIds, accessToken, refreshToken, "password");
        const transformedResponse = await applyTransformHook(authResponse, "login", c.req.raw, user.id);
        const finalResponse = redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth);
        return c.json(finalResponse);
    });

    /**
     * Turn an OAuth request body into the provider's profile of the caller.
     *
     * Both OAuth doors come through here — sign-in and `/link/<provider>` —
     * because both end with that provider identity resolving to an account,
     * so both need the same two controls. The link door used to spend the
     * code without the first and echo the provider's error without the second:
     * a victim's code leaked through a stale registered URI could be linked to
     * the attacker's account, after which the victim's own "Sign in with …"
     * landed there.
     *
     * The redirect URI is allowlisted before the code is spent. The provider's
     * own registered-URI match authorises *every* URI on that OAuth client — a
     * leftover localhost entry, a staging host, a second product sharing the
     * client id — and any of them can mint a code this backend would otherwise
     * accept.
     *
     * A provider's error message is logged, never returned: its token-endpoint
     * error body routinely echoes the client_id, the redirect URI and
     * diagnostics about the credential state.
     */
    async function verifyProviderPayload(provider: OAuthProvider<unknown>, payload: unknown): Promise<OAuthProviderProfile> {
        const requestedRedirectUri = typeof payload === "object" && payload !== null && "redirectUri" in payload
            ? payload.redirectUri
            : undefined;
        if (typeof requestedRedirectUri === "string"
            && !isRedirectUriAllowed(requestedRedirectUri, config.allowedRedirectUris)) {
            throw ApiError.badRequest(
                "redirectUri is not allowed for this backend",
                "REDIRECT_URI_NOT_ALLOWED"
            );
        }

        let externalUser: OAuthProviderProfile | null;
        try {
            externalUser = await provider.verify(payload);
        } catch (err: unknown) {
            logger.error(`[OAuth] ${provider.id} verification threw`, {
                error: err instanceof Error ? err.message : String(err)
            });
            throw ApiError.unauthorized(`Invalid ${provider.id} credentials`, "OAUTH_ERROR");
        }
        if (!externalUser) {
            throw ApiError.unauthorized(`Invalid ${provider.id} credentials`, "INVALID_TOKEN");
        }
        return externalUser;
    }

    /**
     * Take the provider's name and photo where the account has none.
     *
     * Whatever is stored is kept. Nothing records whether the person typed it
     * or an earlier sign-in copied it, and a name they chose is worth more
     * than the provider's newer one. Only the empty fields are written, so a
     * profile saved while this sign-in runs is not put back.
     */
    async function fillEmptyProfile(user: UserData, profile: OAuthProviderProfile): Promise<UserData> {
        const missing = {
            ...(!user.displayName && profile.displayName ? { displayName: profile.displayName } : {}),
            ...(!user.photoUrl && profile.photoUrl ? { photoUrl: profile.photoUrl } : {})
        };
        if (Object.keys(missing).length === 0) return user;
        await authRepo.updateUser(user.id, missing);
        return { ...user, ...missing };
    }

    /**
     * Link a provider's identity to a signed-in account, or refuse when it is
     * somebody else's. Asked of the store after the write: another account may
     * have linked it since the route looked, and a second link writes nothing.
     */
    async function linkIdentityTo(uid: string, provider: string, externalUser: OAuthProviderProfile): Promise<void> {
        await authRepo.linkUserIdentity(uid, provider, externalUser.providerId, identityProfileData(externalUser));
        const owner = await authRepo.getUserByIdentity(provider, externalUser.providerId);
        if (owner && owner.id !== uid) throw identityTaken(provider);
    }

    function identityTaken(provider: string): ApiError {
        return ApiError.conflict(`That ${provider} account is already linked to a different user.`, "IDENTITY_ALREADY_LINKED");
    }

    /**
     * Dynamically mount OAuth provider routes
     */
    if (config.oauthProviders && config.oauthProviders.length > 0) {
        for (const provider of config.oauthProviders) {
            router.post(`/${provider.id}`, limiters.default, async (c) => {
                const payload = parseBody(provider.schema, await c.req.json());
                const externalUser = await verifyProviderPayload(provider, payload);

                // A sign-in like any other, so the hook a deployment uses to
                // refuse one hears about it — it fired for passwords alone.
                if (ops.beforeLogin) {
                    await ops.beforeLogin(normalizeEmail(externalUser.email), "oauth");
                }

                // Find or create user
                let user = await authRepo.getUserByIdentity(provider.id, externalUser.providerId);

                if (!user) {
                    // An account is found and made by its address.
                    if (!normalizeEmail(externalUser.email)) {
                        logger.error(`[OAuth] ${provider.id} gave no email address`);
                        throw ApiError.unauthorized(`${provider.id} shared no email address, which signing in needs.`, "OAUTH_ERROR");
                    }
                    // Check if email exists (link accounts)
                    user = await authRepo.getUserByEmail(externalUser.email);

                    if (user) {
                        const decision = decideOAuthAutoLink({
                            providerEmailVerified: externalUser.emailVerified,
                            existingUser: user
                        });
                        if (!decision.allowed) {
                            // The message is for whoever reads the API response,
                            // and names the endpoint. A login screen shows its
                            // own words instead, chosen by `details.reason`.
                            throw new ApiError(
                                403,
                                "EMAIL_NOT_VERIFIED",
                                `An account with this email already exists with a different sign-in method. ${provider.id} has not verified this email address, so it cannot be linked automatically. Sign in with your existing method, then POST to /auth/link/${provider.id} to link ${provider.id} to your account.`,
                                {
                                    reason: decision.reason,
                                    provider: provider.id
                                }
                            );
                        }
                        if (decision.provesAddress) {
                            // The provider vouched for an address nobody had
                            // proven on this account. That is the owner proving
                            // it, so it settles the account as an email code
                            // does — the password and every identity whose
                            // provider did not vouch go, every session ends —
                            // before this identity is linked and signed in.
                            // A store that cannot detach refuses with 409 here.
                            await confirmAddressOwnership(authRepo, user, null, { apiKeys: apiKeysOf(c) });
                            user = { ...user, emailVerified: true, passwordHash: null };
                        }
                        // Link Provider to existing account
                        await authRepo.linkUserIdentity(user.id, provider.id, externalUser.providerId, identityProfileData(externalUser));

                        user = await fillEmptyProfile(user, externalUser);
                    } else {
                        // Creating an account through an OAuth button is still
                        // registration, and used to be the one account-creating
                        // path that consulted no policy at all — kill switch
                        // included, first-user-becomes-admin included.
                        //
                        // The bare "Registration is disabled" that POST
                        // /auth/register returns is a non-sequitur here: nobody
                        // pressed a Create-account button, they pressed Sign in
                        // with Google and there is no account behind that
                        // identity. Say both halves, since the visitor can see
                        // neither.
                        const noSignupsMessage = `No account exists for this ${provider.id} identity, and new sign-ups are disabled on this backend. Ask an administrator to create your account.`;
                        if (config.disableSelfRegistration) {
                            throw ApiError.forbidden(noSignupsMessage, "REGISTRATION_DISABLED");
                        }
                        let bootstrapRegistration = false;
                        if (!isRegistrationAllowed()) {
                            bootstrapRegistration = await isUserTableEmpty(authRepo);
                            if (!bootstrapRegistration) {
                                throw ApiError.forbidden(noSignupsMessage, "REGISTRATION_DISABLED");
                            }
                            // Same rule as POST /auth/register: the empty-table
                            // exception exists for a laptop, not a hostname.
                            if (!isBootstrapWindowOpen()) {
                                throw ApiError.forbidden(SETUP_REQUIRED_MESSAGE, "SETUP_REQUIRED");
                            }
                        }

                        // Create new user. `emailVerified` was computed for the
                        // link decision above and used to be discarded here, so
                        // every OAuth account sat unverified forever — and was
                        // then exactly the unverified local account the link
                        // decision refuses to trust.
                        // `beforeUserCreate` runs here too: a deployment that
                        // limits sign-ups to its own domain wrote it for every
                        // account, and an OAuth button created them unasked.
                        let createData: CreateUserData = {
                            email: normalizeEmail(externalUser.email),
                            displayName: externalUser.displayName || undefined,
                            photoUrl: externalUser.photoUrl || undefined,
                            emailVerified: externalUser.emailVerified === true
                        };
                        if (ops.beforeUserCreate) {
                            createData = await ops.beforeUserCreate(createData);
                        }
                        user = await authRepo.createUser(createData);

                        await authRepo.linkUserIdentity(user.id, provider.id, externalUser.providerId, identityProfileData(externalUser));

                        // Fire afterUserCreate hook
                        if (ops.afterUserCreate) {
                            try {
                                await ops.afterUserCreate(user);
                            } catch (err) {
                                logger.error("[AuthHooks] afterUserCreate error", { error: err instanceof Error ? err.message : err });
                            }
                        }

                        // Auto-bootstrap: first user in the system gets admin
                        const isFirstUser = await isOnlyUser(authRepo, user.id);

                        if (bootstrapRegistration && !isFirstUser) {
                            // Two sign-ups raced through the empty-table check;
                            // same undo as POST /auth/register.
                            await authRepo.deleteUser(user.id);
                            throw ApiError.forbidden(noSignupsMessage, "REGISTRATION_DISABLED");
                        }

                        if (isFirstUser && isBootstrapWindowOpen()) {
                            await authRepo.setUserRoles(user.id, ["admin"]);
                        } else {
                            const roleToAssign = config.defaultRole ?? config.resolveDefaultRole?.();
                            if (roleToAssign) {
                                // Assign configured default role (never auto-assign admin via registration)
                                await authRepo.assignDefaultRole(user.id, roleToAssign);
                            }
                        }

                        // Send welcome email for new OAuth users (fire-and-forget)
                        sendWelcomeEmail({ email: user.email,
displayName: user.displayName });
                    }
                } else {
                    user = await fillEmptyProfile(user, externalUser);
                }

                const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
                    user.id,
                    c.req.header("user-agent") || "unknown",
                    requestClientAddress(c),
                    { method: provider.id }
                );

                if (ops.onAuthenticated) {
                    const signedIn = user;
                    ops.onAuthenticated(signedIn, "oauth").catch(err => {
                        logger.error("[AuthHooks] onAuthenticated error", { error: err instanceof Error ? err.message : err });
                    });
                }

                const authResponse = buildAuthResponse(user, roleIds, accessToken, refreshToken, provider.id);
                const transformedResponse = await applyTransformHook(authResponse, "oauth", c.req.raw, user.id);
                const finalResponse = redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth);
                return c.json(finalResponse);
            });

            /**
             * POST /auth/link/:provider
             * Attach an OAuth identity to the *already authenticated* account.
             *
             * This is the escape hatch from the `EMAIL_NOT_VERIFIED` rejection
             * on the sign-in route above, and the way to attach a provider
             * whose email differs from the account's.
             *
             * Note the deliberate asymmetry with sign-in: linking here does
             * NOT require the provider to have verified the email, and does
             * not require the emails to match at all. On the sign-in route the
             * provider's email is the *only* evidence tying the incoming
             * identity to an existing account, so an unverified address would
             * let an attacker claim someone else's account. Here the caller
             * has already proven ownership by holding a valid session, and the
             * OAuth credential proves control of the provider identity — the
             * email plays no part in the decision, so its verification status
             * is irrelevant.
             *
             * The identity signs in from now on, so the session has to show it
             * is the owner's (`auth/reauthentication.ts`): with the
             * `linkProof` of `/link/:provider/start`, or, on an account
             * without a password, a recent sign-in. Asked before the
             * provider's one-time code is spent, so a refused call can be
             * repeated with the proof.
             */
            const linkRule = { action: `link ${provider.id} to this account` };
            const requireLinkProof = proof.require({
                ...linkRule,
                // The body is the provider's own sign-in payload.
                bodyIsNotOurs: true,
                unless: async (c, session) => {
                    const { linkProof } = splitLinkProof(await c.req.json().catch(() => undefined));
                    const started = linkProof ? await jwt.verifyPurposeToken<LinkProofClaims>(LINK_PROOF_PURPOSE, linkProof) : null;
                    return !!started
                        && started.uid === session.uid && started.sid === session.sid && started.provider === provider.id;
                }
            });

            /**
             * POST /auth/link/:provider/start { password? }
             *
             * Show who is asking before the redirect to the provider. The page
             * that comes back is a new one, without the password that was
             * typed, and the sign-in may no longer be recent. The answer's
             * `linkProof` carries it across: for this account, this session
             * and this provider, for ten minutes.
             */
            router.post(`/link/${provider.id}/start`, limiters.default, requireLiveSession, proof.require(linkRule), async (c) => {
                const session = c.get("user") as AccessTokenPayload;
                const claims: LinkProofClaims = { uid: session.uid, sid: session.sid, provider: provider.id };
                return c.json({
                    linkProof: await jwt.signPurposeToken(LINK_PROOF_PURPOSE, { ...claims }, LINK_PROOF_TTL_SECONDS),
                    expiresAt: new Date(Date.now() + LINK_PROOF_TTL_SECONDS * 1000).toISOString()
                });
            });

            router.post(`/link/${provider.id}`, limiters.default, requireLiveSession, requireLinkProof, async (c) => {
                const userCtx = c.get("user") as AccessTokenPayload | undefined;
                if (!userCtx) {
                    throw ApiError.unauthorized("Not authenticated");
                }

                const payload = parseBody(provider.schema, splitLinkProof(await c.req.json()).signIn);
                const externalUser = await verifyProviderPayload(provider, payload);

                // Refuse to attach an identity that already belongs to someone
                // else — one provider identity must resolve to exactly one
                // user, or the sign-in lookup above becomes ambiguous.
                const identityOwner = await authRepo.getUserByIdentity(provider.id, externalUser.providerId);
                if (identityOwner && identityOwner.id !== userCtx.uid) {
                    throw identityTaken(provider.id);
                }
                if (identityOwner) {
                    // Already linked to this same user — idempotent success.
                    return c.json({
                        success: true,
                        provider: provider.id,
                        alreadyLinked: true,
                        photoURL: externalUser.photoUrl ?? null
                    });
                }

                // A guest that links a provider is becoming an account — the
                // same step `/anonymous/link` takes with a password — so it
                // answers to registration's controls and comes out of it an
                // account: not a guest, with the provider's address when the
                // provider vouches for it, and a session that says so. Linked
                // and left a guest, every later sign-in with that provider
                // returned the guest, and `cora.is_anonymous()` kept refusing it.
                const linking = await authRepo.getUserById(userCtx.uid);
                if (linking?.isAnonymous) {
                    if (!isRegistrationAllowed()) {
                        throw ApiError.forbidden("A guest cannot become an account here: registration is disabled on this backend.", "REGISTRATION_DISABLED");
                    }
                    const vouchedEmail = externalUser.emailVerified === true ? normalizeEmail(externalUser.email) || undefined : undefined;
                    if (vouchedEmail && await authRepo.getUserByEmail(vouchedEmail)) {
                        throw ApiError.conflict(
                            `An account with this ${provider.id} address already exists. Sign in to it instead.`,
                            "EMAIL_EXISTS"
                        );
                    }
                    let upgrade: CreateUserData = {
                        email: vouchedEmail ?? linking.email,
                        ...(vouchedEmail ? { emailVerified: true } : {})
                    };
                    if (ops.beforeUserCreate) upgrade = await ops.beforeUserCreate(upgrade);
                    await linkIdentityTo(userCtx.uid, provider.id, externalUser);
                    const upgraded = await authRepo.updateUser(userCtx.uid, {
                        email: normalizeEmail(upgrade.email),
                        ...(upgrade.emailVerified !== undefined ? { emailVerified: upgrade.emailVerified } : {}),
                        isAnonymous: false
                    });
                    if (!upgraded) throw ApiError.notFound("User not found");
                    // An upgrade with a password still waiting on its link is
                    // settled by this one: the link would move the account.
                    await cancelEmailChange(authRepo, upgraded.id);
                    const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
                        upgraded.id,
                        c.req.header("user-agent") || "unknown",
                        requestClientAddress(c),
                        { method: provider.id }
                    );
                    const authResponse = buildAuthResponse(upgraded, roleIds, accessToken, refreshToken, provider.id);
                    const transformedResponse = await applyTransformHook(authResponse, "oauth", c.req.raw, upgraded.id);
                    return c.json({
                        ...redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth),
                        success: true,
                        provider: provider.id,
                        alreadyLinked: false,
                        photoURL: externalUser.photoUrl ?? null
                    });
                }

                await linkIdentityTo(userCtx.uid, provider.id, externalUser);
                await assertNotEndedMeanwhile(authRepo, userCtx, async () =>
                    authRepo.unlinkUserIdentity?.(userCtx.uid, provider.id, externalUser.providerId));

                return c.json({
                    success: true,
                    provider: provider.id,
                    alreadyLinked: false,
                    // The profile picture the provider just handed us, passed
                    // back rather than dropped.
                    //
                    // `verify` fetches it on every provider that has one, and
                    // sign-in uses it: both branches above call `updateUser`
                    // with `externalUser.photoUrl`. This route asked for the
                    // same profile, got the same answer and threw it away, so
                    // an app whose users link an account *after* signing up had
                    // no route to a picture at all — which is not a smaller
                    // case than sign-in, it is the normal one for any product
                    // where the account came first.
                    //
                    // Returned rather than stored, deliberately. These URLs are
                    // signed and expire (LinkedIn's `media.licdn.com` links
                    // within weeks), so a column holding one is a column that
                    // silently turns into a broken image later. The caller gets
                    // it while it is still good and decides what to do — copy
                    // the bytes somewhere it owns, or nothing.
                    photoURL: externalUser.photoUrl ?? null
                });
            });
        }
    }

    /**
     * POST /auth/forgot-password
     * Request password reset email
     */
    router.post(
        "/forgot-password",
        limiters.strict,
        // Per sender and address, then per address, as well as per-IP.
        // `strictAuthLimiter` bounds a machine; an IP is the attacker's to
        // rotate and the mailbox being filled is not, so without this a
        // distributed run puts an unbounded number of reset messages into one
        // person's inbox, from this deployment's domain. See
        // `recipientEmailLimiter`.
        captureRecipientEmail,
        limiters.recipientEmail,
        ...(captcha.forgotPassword ? [captcha.forgotPassword] : []),
        recipientEmailTotal,
        async (c) => {
        const startedAt = Date.now();
        const { email } = parseBody(forgotPasswordSchema, await c.req.json());

        // Check if email service is configured
        if (!isEmailConfigured()) {
            throw ApiError.serviceUnavailable("Email service not configured. Password reset is not available.", "EMAIL_NOT_CONFIGURED");
        }

        // Always return success (security: don't reveal if email exists)
        // But only send email if user exists
        const user = await authRepo.getUserByEmail(email);

        if (user) {
            // Generate reset token
            const token = generateSecureToken();
            const tokenHash = hashToken(token);
            const expiresAt = getPasswordResetExpiry();

            await authRepo.createPasswordResetToken(user.id, tokenHash, expiresAt);

            // Build reset URL
            const baseUrl = resolveEmailLinkBase(emailConfig, "resetPassword");
            const resetUrl = `${baseUrl}/reset-password?token=${token}`;

            // Get email template
            const { appName, logoUrl } = resolveEmailBranding(emailConfig);
            const templateFn = emailConfig?.templates?.passwordReset;
            const emailContent = templateFn
                ? templateFn(resetUrl, { email: user.email,
displayName: user.displayName })
                : getPasswordResetTemplate(resetUrl, { email: user.email,
displayName: user.displayName }, appName, logoUrl);

            // Deliberately NOT awaited.
            //
            // An SMTP round trip is the largest and most variable thing this
            // handler does, and it only happens on the branch where the address
            // exists — so awaiting it made the response TIME the answer to the
            // question the response TEXT refuses to answer. A failure was
            // already withheld from the caller for the same reason; the only
            // change is that the log line arrives after the response.
            void emailService!.send({
                to: user.email,
                subject: emailContent.subject,
                html: emailContent.html,
                text: emailContent.text
            }).catch((emailError: unknown) => {
                logger.error("Failed to send password reset email", { error: emailError instanceof Error ? emailError.message : emailError });
            });
        }

        // Held to a floor, so a known address and an unknown one take the same
        // time to answer. See `RECIPIENT_ROUTE_FLOOR_MS`.
        return notBefore(startedAt, RECIPIENT_ROUTE_FLOOR_MS, c.json({
            success: true,
            message: "If an account with that email exists, a password reset link has been sent."
        }));
    });

    /**
     * POST /auth/reset-password
     * Reset password using token
     */
    router.post("/reset-password", limiters.strict, async (c) => {
        const { token, password } = parseBody(resetPasswordSchema, await c.req.json());

        // Validate password strength
        const passwordValidation = ops.validatePasswordStrength(password);
        if (!passwordValidation.valid) {
            throw ApiError.badRequest(passwordValidation.errors.join(". "), "WEAK_PASSWORD");
        }

        // Find valid token
        const tokenHash = hashToken(token);
        const storedToken = await authRepo.findValidPasswordResetToken(tokenHash);

        if (!storedToken) {
            throw ApiError.badRequest("Invalid or expired reset token", "INVALID_TOKEN");
        }

        // Spent before the password changes, not after: two requests can both
        // find the link valid, and only the one whose mark takes it may set a
        // password.
        if (await authRepo.markPasswordResetTokenUsed(tokenHash) === false) {
            throw ApiError.badRequest("Invalid or expired reset token", "INVALID_TOKEN");
        }

        // Update the password and log out every session. The whole point of a
        // reset is that someone else may be holding a token and actively
        // refreshing it; see `replaceUserPassword` for why deleting the rows
        // alone does not catch them.
        //
        // The link was read out of the inbox, so on an account whose address
        // nobody had proven this is the owner proving it: the identities
        // somebody else may have signed up with go too, and the account is
        // verified — see `confirmAddressOwnership`. It is also how an invited
        // user accepts the invitation.
        const passwordHash = await ops.hashPassword(password);
        const account = await authRepo.getUserById(storedToken.uid);
        if (account && !account.emailVerified) {
            await confirmAddressOwnership(authRepo, account, passwordHash, { apiKeys: apiKeysOf(c) });
        } else {
            await replaceUserPassword(authRepo, storedToken.uid, passwordHash);
        }

        if (ops.onAuthenticated && account) {
            ops.onAuthenticated(account, "password-reset").catch(err => {
                logger.error("[AuthHooks] onAuthenticated error", { error: err instanceof Error ? err.message : err });
            });
        }

        // Fire onPasswordReset hook (fire-and-forget)
        if (ops.onPasswordReset) {
            ops.onPasswordReset(storedToken.uid).catch(err => {
                logger.error("[AuthHooks] onPasswordReset error", { error: err instanceof Error ? err.message : err });
            });
        }

        return c.json({ success: true,
message: "Password has been reset successfully" });
    });

    /**
     * POST /auth/change-password
     * Change password for authenticated user
     */
    router.post("/change-password", requireLiveSession, proof.attempts, async (c) => {
        const userCtx = c.get("user") as { uid: string; roles?: string[]; aal?: "aal1" | "aal2" } | undefined;
        if (!userCtx) {
            throw ApiError.unauthorized("Not authenticated");
        }

        const { oldPassword, newPassword } = parseBody(changePasswordSchema, await c.req.json());

        // Get user
        const user = await authRepo.getUserById(userCtx.uid);
        if (!user || !user.passwordHash) {
            throw ApiError.badRequest("Cannot change password for this account", "INVALID_ACCOUNT");
        }

        // Verify old password
        const refusal = () => ApiError.unauthorized("Current password is incorrect", "INVALID_CREDENTIALS");
        const isValidOldPassword = await ops.verifyPassword(oldPassword, user.passwordHash);
        if (!isValidOldPassword) {
            throw refusal();
        }

        // Validate new password strength
        const passwordValidation = ops.validatePasswordStrength(newPassword);
        if (!passwordValidation.valid) {
            throw ApiError.badRequest(passwordValidation.errors.join(". "), "WEAK_PASSWORD");
        }

        // Update the password and log out every session, this one included —
        // then sign this device back in. Every other device has to sign in
        // with the new password, which is why the password was changed; this
        // one just proved the old password, so it gets a fresh session at the
        // level it already had, rather than a success answer and a session the
        // server had just revoked (which signed the app out on its next call).
        //
        // Written over the hash just judged and no other: the owner's reset
        // may have landed while this was hashing. A sign-in may have upgraded
        // an imported hash as well, so the old password is asked again.
        const passwordHash = await ops.hashPassword(newPassword);
        let replacing = user.passwordHash;
        while (!(await replaceUserPassword(authRepo, user.id, passwordHash, { replacing }))) {
            const stored = (await authRepo.getUserById(user.id))?.passwordHash;
            if (!stored || !(await ops.verifyPassword(oldPassword, stored))) throw refusal();
            replacing = stored;
        }

        const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
            user.id,
            c.req.header("user-agent") || "unknown",
            requestClientAddress(c),
            {
                skipMfaGate: true,
                aal: userCtx.aal === "aal2" ? "aal2" : "aal1",
                method: "password",
                stillAccepted: passwordStillAccepted(user.id, passwordHash, newPassword, refusal)
            }
        );
        const authResponse = buildAuthResponse(user, roleIds, accessToken, refreshToken, "password");
        const transformedResponse = await applyTransformHook(authResponse, "login", c.req.raw, user.id,
            "The password has been changed, but this device could not be signed in again. Sign in with the new password.");
        return c.json({
            ...redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth),
            success: true,
            message: "Password has been changed successfully"
        });
    });

    /**
     * POST /auth/send-verification
     * Send email verification link (authenticated)
     *
     * Two limiters, because they bound different things: `strictAuthLimiter`
     * bounds the caller by IP as it does on every other email-sending route, and
     * `verificationEmailLimiter` bounds how much mail one account — i.e. one
     * recipient address — can be made to receive. Authentication is not a bound
     * here: the address is unverified by construction, so an attacker can hold a
     * session for a mailbox that is not theirs.
     */
    router.post("/send-verification", limiters.strict, requireLiveSession, limiters.verificationEmail, async (c) => {
        const userCtx = c.get("user") as { uid: string; roles?: string[] } | undefined;
        if (!userCtx) {
            throw ApiError.unauthorized("Not authenticated");
        }

        // Check if email service is configured
        if (!isEmailConfigured()) {
            throw ApiError.serviceUnavailable("Email service not configured. Email verification is not available.", "EMAIL_NOT_CONFIGURED");
        }

        const user = await authRepo.getUserById(userCtx.uid);
        if (!user) {
            throw ApiError.notFound("User not found");
        }

        if (user.emailVerified) {
            throw ApiError.badRequest("Email is already verified", "ALREADY_VERIFIED");
        }
        if (!isDeliverableAddress(user.email)) {
            throw ApiError.badRequest("This account has no address mail can reach. Set a real email address first.", "UNDELIVERABLE_ADDRESS");
        }

        await sendVerificationMail(user);

        return c.json({ success: true,
message: "Verification email sent" });
    });

    /**
     * Who proved what, when a verification link is followed.
     *
     * The link proves the inbox. It does not prove whoever registered the
     * address is that inbox's owner: anyone can register someone else's
     * address, leave a password on it, and ask for the link to be mailed. So a
     * first proof of address keeps only what the person following the link
     * also proved — and takes the rest off, as a magic link, an email code or
     * a reset does (`confirmAddressOwnership`):
     *
     * - `session`: the request carries a live session of this very account.
     *   Only whoever put the credentials on it can hold one, and they now hold
     *   the inbox too — nothing on the account is a stranger's.
     * - `password`: the request carries the account's password.
     * - `none`: the password and every identity whose provider did not vouch
     *   for the address are removed, and every session ends.
     */
    async function verificationProof(c: Context<HonoEnv>, user: { id: string; passwordHash?: string | null }, password: string | undefined): Promise<"session" | "password" | "none"> {
        const bearer = extractBearerToken(c.req.header("authorization"));
        if (bearer !== undefined) {
            const payload = await jwt.verifyAccessToken(bearer);
            if (payload?.uid === user.id && (await judgeAccessToken(authRepo, payload)).live) return "session";
        }
        if (password !== undefined) {
            if (!user.passwordHash || !(await ops.verifyPassword(password, user.passwordHash))) {
                throw ApiError.unauthorized("That is not this account's password.", "INVALID_CREDENTIALS");
            }
            return "password";
        }
        return "none";
    }

    /**
     * The account a verification token names, if the token is live, with the
     * address it proves.
     *
     * The token may be a guest's upgrade waiting for this link: the guest then
     * comes back with the address it is getting, and `guestUpgradeToken` for
     * `confirmAddressOwnership` to move it there. An address somebody took
     * meanwhile is a 409 here, before anything on the guest is touched.
     */
    async function accountForVerificationToken(token: string): Promise<{ user: UserData; guestUpgradeToken?: string }> {
        const tokenHash = hashToken(token);
        const user = await authRepo.getUserByVerificationToken(tokenHash);
        const live = (sentAt: Date | null | undefined) => !sentAt || Date.now() - sentAt.getTime() <= EMAIL_VERIFICATION_TTL_MS;
        if (user && live(user.emailVerificationSentAt)) return { user };

        const upgrade = user ? null : await authRepo.findPendingEmailChange?.(tokenHash) ?? null;
        if (!upgrade?.user.isAnonymous || !live(upgrade.change.sentAt)) {
            throw ApiError.badRequest("Invalid or expired verification token", "INVALID_TOKEN");
        }
        if (await authRepo.getUserByEmail(upgrade.change.email)) {
            throw ApiError.conflict("Email already registered", "EMAIL_EXISTS");
        }
        return { user: { ...upgrade.user, email: upgrade.change.email }, guestUpgradeToken: tokenHash };
    }

    /**
     * GET /auth/verify-email?token=
     * Verify an address by its link. Keeps what the request proves — a live
     * session of the account — and removes what nobody proved. See
     * `verificationProof`; `POST` is the same with a password and a choice.
     */
    router.get("/verify-email", limiters.strict, async (c) => {
        const token = c.req.query("token");
        if (!token) {
            throw ApiError.badRequest("Verification token is required", "INVALID_INPUT");
        }
        const { user, guestUpgradeToken } = await accountForVerificationToken(token);
        const proof = await verificationProof(c, user, undefined);
        const outcome = await confirmAddressOwnership(authRepo, user, null, { apiKeys: apiKeysOf(c), everythingProven: proof === "session", guestUpgradeToken });
        return c.json({
            success: true,
            message: "Email verified successfully",
            passwordRemoved: outcome.removedPassword,
            removedProviders: outcome.removedProviders
        });
    });

    /**
     * POST /auth/verify-email { token, password?, removeUnproven? }
     *
     * The same proof as `GET`, with the two things a link alone cannot say:
     *
     * - `password` proves the account's password, which is then kept, and
     *   signs the caller in — they have just proven both the address and the
     *   password. This is how a confirm-first registration completes, and a
     *   guest's upgrade followed on another device.
     * - With neither a session nor a password, an account carrying a password
     *   or an identity nobody proved is answered `409 PROOF_REQUIRED` and the
     *   token is left unspent, so the person holding the link can choose:
     *   prove the password, or `removeUnproven: true` to verify without it.
     */
    router.post("/verify-email", limiters.strict, async (c) => {
        const { token, password, removeUnproven } = parseBody(verifyEmailSchema, await c.req.json());
        const { user, guestUpgradeToken } = await accountForVerificationToken(token);
        const proof = await verificationProof(c, user, password);

        if (proof === "none" && !removeUnproven) {
            const unprovenProviders = (await authRepo.getUserIdentities(user.id))
                .filter(identity => !identityVouchesForAddress(identity, user.email))
                .map(identity => identity.provider);
            if (user.passwordHash || unprovenProviders.length > 0) {
                throw new ApiError(409, "PROOF_REQUIRED",
                    "This account has a way to sign in that was set before its address was verified. " +
                    "Enter its password to keep it, or verify without it and it is removed.",
                    { password: Boolean(user.passwordHash), providers: unprovenProviders });
            }
        }

        const outcome = await confirmAddressOwnership(
            authRepo,
            user,
            proof === "password" ? user.passwordHash ?? null : null,
            { apiKeys: apiKeysOf(c), everythingProven: proof === "session", guestUpgradeToken }
        );

        // A guest following its own link holds a session that says it is one,
        // so it gets the account's.
        const signsIn = proof === "password" || (proof === "session" && guestUpgradeToken !== undefined);
        if (!signsIn) {
            return c.json({
                success: true,
                message: "Email verified successfully",
                passwordRemoved: outcome.removedPassword,
                removedProviders: outcome.removedProviders
            });
        }

        // Address and password both proven: a sign-in. Through the same
        // session minting every sign-in uses, the MFA gate included.
        const { roleIds, accessToken, refreshToken } = await createSessionAndTokens(
            user.id,
            c.req.header("user-agent") || "unknown",
            requestClientAddress(c),
            {
                method: "password",
                ...(password !== undefined && user.passwordHash
                    ? {
                        stillAccepted: passwordStillAccepted(user.id, user.passwordHash, password, () =>
                            ApiError.unauthorized("That is not this account's password.", "INVALID_CREDENTIALS"))
                    }
                    : {})
            }
        );
        const verified = { ...user, emailVerified: true, isAnonymous: false };
        const authResponse = buildAuthResponse(verified, roleIds, accessToken, refreshToken, "password");
        const transformedResponse = await applyTransformHook(authResponse, "login", c.req.raw, user.id,
            "The address has been confirmed, but this device could not be signed in. Sign in with your password.");
        return c.json({
            ...redactRefreshToken(transformedResponse, c, refreshToken, config.cookieAuth),
            success: true,
            passwordRemoved: false,
            removedProviders: outcome.removedProviders
        });
    });

    /**
     * POST /auth/refresh
     * Refresh access token using refresh token
     */
    router.post("/refresh", async (c) => {
        // Cookie mode sends NO body: the refresh token lives in the httpOnly
        // cookie, which is the entire point of it. Hono's `json()` throws
        // "Unexpected end of JSON input" on an empty body, so parsing it
        // unguarded turned every cookie-mode refresh into a 500 — and clients
        // refresh on page load, so sessions never restored and users were
        // signed out on every reload.
        //
        // `refreshToken` is already optional under cookieAuth and
        // `presentedRefreshToken` already falls back to the cookie; this is only
        // what makes that reachable.
        const body = await c.req.json().catch(() => ({}));
        const parsed = parseBody(refreshSchema, body);
        const reuseWindowMs = Math.max(0, config.refreshTokenReuseIntervalSeconds ?? 10) * 1000;
        const { token: refreshToken, redirect } = await presentedRefreshToken(c, parsed, config.cookieAuth, async token => {
            const row = await authRepo.findRefreshTokenByHash(await hashRefreshToken(token));
            if (!row) return null;
            const superseded = (supersededForMs(row) ?? 0) > reuseWindowMs;
            return { sessionId: row.sessionId, issuedAt: row.createdAt, usable: !row.revoked && row.expiresAt > new Date() && !superseded };
        });
        // 307: the browser sends the same request again, with the cookies it
        // holds after this answer.
        if (redirect) return c.body(null, 307, { Location: redirect });

        if (!refreshToken) {
            // A probe that presents no token is a visitor with no session, and
            // that is the whole answer: 204, nothing to restore. A 401 would
            // put a red "Failed to load resource" line in the console of every
            // new visitor's first page. Only the absence of a token is answered
            // this way; a token that is presented and refused — unknown,
            // expired, revoked — is refused below, probe or not.
            if (parsed.probe === true) return c.body(null, 204);
            // Presenting no token at all is not a malformed request — it is an
            // unauthenticated one, and the overwhelmingly common case is a
            // first-time visitor, because clients refresh on page load before
            // they know whether a session exists. Answering 400 INVALID_INPUT
            // told them their request was wrong and logged a warning for every
            // anonymous page view. The invalid- and expired-token branches below
            // already answer 401; having no token is the same class of thing.
            throw ApiError.unauthenticated("No refresh token presented", "NO_SESSION");
        }

        const tokenHash = await hashRefreshToken(refreshToken);
        const storedToken = await authRepo.findRefreshTokenByHash(tokenHash);

        if (!storedToken) {
            // Deliberately NOT clearing the cookie. A token we do not recognise
            // means we cannot authenticate THIS request; it does not mean the
            // credential in the browser should be destroyed. Clearing here made
            // any single stale request — a duplicate from a second tab, a retry
            // after a rolled pod — permanently sign out a user whose session was
            // otherwise perfectly alive, because the good cookie went with it.
            throw ApiError.unauthorized("Invalid refresh token", "INVALID_TOKEN");
        }

        if (storedToken.revoked) {
            // A hard kill: logout, a remotely revoked device, an admin action.
            // Unlike the case above this session really is over, so clearing is
            // correct — there is nothing left for the cookie to authenticate.
            clearRefreshCookie(c, config.cookieAuth);
            throw ApiError.unauthorized("Session has been revoked", "SESSION_REVOKED");
        }

        if (new Date() > storedToken.expiresAt) {
            await authRepo.deleteRefreshToken(tokenHash);
            clearRefreshCookie(c, config.cookieAuth);
            throw ApiError.unauthorized("Refresh token expired", "TOKEN_EXPIRED");
        }

        // A session that began before the user's revocation mark is void, even
        // if its row survived. This closes the race in which a refresh already
        // in flight inserts a rotated token microseconds after a password reset
        // has deleted every row it could see. A mark that cannot be read is no
        // answer: the refresh fails, and the token is good for the next try.
        const sessionStartedAt = storedToken.sessionStartedAt ?? storedToken.createdAt;
        const tokensValidAfter = await authRepo.getTokensValidAfter?.(storedToken.uid);
        if (tokensValidAfter && sessionStartedAt < tokensValidAfter) {
            await authRepo.deleteRefreshToken(tokenHash);
            clearRefreshCookie(c, config.cookieAuth);
            throw ApiError.unauthorized("Session has been revoked", "SESSION_REVOKED");
        }

        // A token that was already rotated away is the normal signature of a
        // client that never received the answer — a response lost to a deploy,
        // a suspended laptop, two tabs booting together. Inside the reuse window
        // it earns a fresh token of the same session rather than a 401.
        const supersededFor = supersededForMs(storedToken);
        if (supersededFor !== null && supersededFor > reuseWindowMs) {
            // A token replayed long after it was superseded is either a
            // straggler — a client that lost an answer and slept — or a copy
            // someone else is using. Which risk to take is the deployment's
            // call (`refreshTokenReuse`):
            //
            // - "reject" (default): decline the request, leave the session
            //   standing. Its live token is still good, and punishing its
            //   holder for a late straggler is how a legitimate user gets
            //   signed out. This is not reuse *detection*: a thief who
            //   refreshes first keeps the session and the owner is the one
            //   refused.
            // - "revoke-session": end the whole sign-in, both holders included,
            //   as GoTrue does — the owner signs in again, the thief is out.
            //
            // Logged either way: it is what a stolen token looks like.
            const revoke = config.refreshTokenReuse === "revoke-session";
            logger.warn("[Security Audit] Refresh token replayed after the reuse window", {
                eventType: "auth.refresh.reuse",
                uid: storedToken.uid,
                sessionId: storedToken.sessionId,
                supersededSecondsAgo: Math.round(supersededFor / 1000),
                userAgent: c.req.header("user-agent") || "unknown",
                sessionRevoked: revoke
            });
            if (revoke) {
                if (storedToken.sessionId && authRepo.revokeRefreshTokenSession) {
                    await authRepo.revokeRefreshTokenSession(storedToken.sessionId);
                } else {
                    await authRepo.deleteRefreshToken(tokenHash);
                }
                // The thief this ends may have asked for one.
                await cancelEmailChange(authRepo, storedToken.uid);
                clearRefreshCookie(c, config.cookieAuth);
                throw ApiError.unauthorized("Refresh token already used; this session has been ended", "SESSION_REVOKED");
            }
            throw ApiError.unauthorized("Refresh token already used", "TOKEN_ALREADY_USED");
        }

        // Generate new tokens
        const roleIds = await authRepo.getUserRoleIds(storedToken.uid);

        // Returned with the tokens, so a client can restore a session from an
        // httpOnly cookie alone. It also says whether the account is disabled
        // and whether it is a guest's, so nothing is issued while it cannot be
        // read: a guest's token would pass for a real account's.
        const user = await authRepo.getUserById(storedToken.uid).catch((error: unknown) => {
            if (isDatabaseUnreachable(error)) throw error;
            logger.warn("[Auth] Could not read the account behind a refresh; refusing it", { uid: storedToken.uid, error });
            throw new ApiError(503, "ROLE_LOOKUP_FAILED", "Could not verify your account. Please try again.");
        });

        // A disabled account keeps no session: refresh is how a session lives
        // past its access token, so it ends here too.
        // So does one under a reserved id, which no token may name.
        if (user?.disabled || isReservedUserId(storedToken.uid)) {
            await authRepo.deleteRefreshToken(tokenHash);
            clearRefreshCookie(c, config.cookieAuth);
            throw ApiError.unauthorized("This account has been disabled", "ACCOUNT_DISABLED");
        }

        // The assurance level is a property of the sign-in, and rotation is not
        // a new sign-in — so it is read off the presented token's row and
        // carried forward. Hardcoding `aal1` here meant an MFA-verified session
        // silently dropped back to password-grade within one access-token
        // lifetime, which both defeats the step-up and locks the user out of
        // the operations that require it. A row with no stored value (written
        // before the column existed, or by a repository that does not keep it)
        // reads as `aal1`, the restrictive value.
        const sessionAal: "aal1" | "aal2" = storedToken.aal === "aal2" ? "aal2" : "aal1";
        // How the session was signed in, carried the same way and for the same
        // reason: a refresh is not a sign-in. A row from before the column
        // existed says nothing, and reads as the password sign-in it most
        // likely was — which is what every refresh used to answer.
        const sessionMethod = storedToken.method ?? "password";

        // Allow customization of access token claims via hook
        let customClaims: Record<string, unknown> | undefined;
        if (ops.customizeAccessToken && user) {
            const defaultClaims: Record<string, unknown> = { uid: storedToken.uid,
roles: roleIds,
aal: sessionAal };
            customClaims = await ops.customizeAccessToken(defaultClaims, user);
        }

        // The guest flag is carried across a rotation, from the user row
        // rather than from the old token: a session that WAS anonymous and has
        // since been upgraded to a real account should stop being a guest at
        // its next refresh, not at its next sign-in.
        const sessionId = storedToken.sessionId ?? storedToken.id;
        const newAccessToken = await jwt.generateAccessToken(
            storedToken.uid, roleIds, sessionAal, customClaims, user?.isAnonymous === true, sessionId
        );
        const newRefreshToken = generateRefreshToken();

        const tokensOnlyResponse: AuthResponsePayload = {
            tokens: {
                accessToken: newAccessToken,
                refreshToken: newRefreshToken,
                accessTokenExpiresAt: jwt.getAccessTokenExpiry()
            }
        };
        let refreshResponse: AuthResponsePayload = tokensOnlyResponse;
        if (user) {
            try {
                const built = buildAuthResponse(user, roleIds, newAccessToken, newRefreshToken, sessionMethod);
                // The client replaces its user with this one, so it says what
                // `/me` says of an address change still waiting on its link.
                refreshResponse = built.user
                    ? { ...built, user: { ...built.user, pendingEmail: await livePendingEmail(authRepo, user.id) } }
                    : built;
            } catch (err: unknown) {
                logger.warn("[Auth] Could not build enriched refresh response; returning tokens only", {
                    error: err instanceof Error ? err.message : String(err)
                });
                refreshResponse = tokensOnlyResponse;
            }
        }
        // Before the rotation: a hook that fails must leave the presented token
        // good for the next try, or its outage signs everybody out.
        const transformedResponse = await applyTransformHook(refreshResponse, "refresh", c.req.raw, storedToken.uid);

        // Rotate: mark the presented token superseded and mint its successor
        // into the same session. Note the ORDER and the absence of a delete —
        // the old row has to survive, because it is the only thing that can
        // tell a client replaying it apart from a stranger.
        //
        // If the presented token was ALREADY superseded (a replay inside the
        // reuse window, allowed above), leave the existing rotation stamp alone
        // and simply add a sibling: two tabs then hold two live tokens of one
        // session, which is exactly what we want them to have.
        const userAgent = c.req.header("user-agent") || "unknown";
        const ipAddress = requestClientAddress(c);
        const session = {
            id: sessionId,
            startedAt: sessionStartedAt,
            aal: sessionAal,
            method: sessionMethod
        };

        if (supersededFor === null) {
            if (authRepo.markRefreshTokenRotated) {
                await authRepo.markRefreshTokenRotated(tokenHash);
            } else {
                // Repository from an older release: no way to record the
                // supersession, so fall back to the lossy delete.
                await authRepo.deleteRefreshToken(tokenHash);
            }
        }

        // Written only while the presented token is still live: a sign-out
        // that landed after the checks above has revoked this session, and a
        // token written into it anyway would bring it back — in cookie mode by
        // re-setting the cookie. The repository decides that in the database
        // (see `RefreshTokenSession.rotatedFrom`). Not asked when the presented
        // row was deleted above for want of `markRefreshTokenRotated`: there is
        // no row left to hold the write to.
        const presentedKept = supersededFor !== null || typeof authRepo.markRefreshTokenRotated === "function";
        const minted = await authRepo.createRefreshToken(
            storedToken.uid,
            await hashRefreshToken(newRefreshToken),
            jwt.getRefreshTokenExpiry(),
            userAgent,
            ipAddress,
            presentedKept ? { ...session, rotatedFrom: tokenHash } : session
        );
        if (minted === false) {
            clearRefreshCookie(c, config.cookieAuth);
            throw ApiError.unauthorized("Session has been revoked", "SESSION_REVOKED");
        }

        // Housekeeping, deliberately after the new token exists and never
        // allowed to fail the request: rotation adds a row per refresh, and
        // nothing else would ever remove them.
        //
        // Under "revoke-session" a superseded row is what a replay is
        // recognised by, however late it comes, so it stays until it expires:
        // no rotation predates the epoch, which leaves the prune the expired.
        authRepo.pruneRefreshTokens?.(
            storedToken.uid,
            session.id,
            config.refreshTokenReuse === "revoke-session" ? new Date(0) : new Date(Date.now() - reuseWindowMs)
        ).catch((err: unknown) => {
            logger.warn("[Auth] Refresh token prune failed", {
                error: err instanceof Error ? err.message : String(err)
            });
        });

        if (ops.onAuthenticated && user) {
            ops.onAuthenticated(user, "refresh").catch(err => {
                logger.error("[AuthHooks] onAuthenticated error", { error: err instanceof Error ? err.message : err });
            });
        }
        const finalResponse = redactRefreshToken(transformedResponse, c, newRefreshToken, config.cookieAuth);
        return c.json(finalResponse);
    });

    // ═══════════════════════════════════════════════════════════════════════
    // Self-service email change
    // ═══════════════════════════════════════════════════════════════════════
    mountEmailChangeRoutes({ router, config, ops, parseBody, requireLiveSession, limiters, currentPasswordLimiter: proof.attempts });

    mountSessionRoutes({
        router,
        config,
        jwt,
        limiters,
        ops,
        parseBody,
        buildAuthResponse,
        createSessionAndTokens,
        applyTransformHook,
        requireLiveSession,
        sendVerificationMail: sendVerificationMailInBackground,
        mailConfirmationAgain,
        registrationGuards,
        mailVerificationLink,
        answerConfirmFirst
    });

    // ═══════════════════════════════════════════════════════════════════════
    // MFA / TOTP
    // ═══════════════════════════════════════════════════════════════════════
    mountMfaRoutes({
        router,
        config,
        jwt,
        limiters,
        ops,
        parseBody,
        buildAuthResponse,
        createSessionAndTokens,
        applyTransformHook,
        requireLiveSession,
        proof
    });

    // ═══════════════════════════════════════════════════════════════════════
    // Magic Link (passwordless email login)
    // ═══════════════════════════════════════════════════════════════════════
    if (config.enableMagicLink) {
        mountMagicLinkRoutes({
            router,
            config,
            limiters,
            recipientEmailTotal,
            ops,
            parseBody,
            buildAuthResponse,
            createSessionAndTokens,
            applyTransformHook,
            captchaMiddleware: captcha.magicLink
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Email one-time codes (six digits, for devices a link cannot reach)
    // ═══════════════════════════════════════════════════════════════════════
    if (config.enableEmailOtp) {
        mountOtpRoutes({
            router,
            config,
            limiters,
            ops,
            parseBody,
            buildAuthResponse,
            createSessionAndTokens,
            applyTransformHook,
            captchaMiddleware: captcha.emailOtp
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Device sign-in (a terminal signs in through a browser)
    // ═══════════════════════════════════════════════════════════════════════
    if (config.deviceLogin) {
        mountDeviceLoginRoutes({
            router,
            config,
            deviceLogin: config.deviceLogin,
            limiters,
            ops,
            parseBody,
            requireLiveSession,
            proof,
            buildAuthResponse,
            createSessionAndTokens,
            applyTransformHook
        });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // Platform sign-in (a project's owner, sent by the platform's console)
    // ═══════════════════════════════════════════════════════════════════════
    if (config.platformSignIn) {
        mountPlatformSignInRoutes({
            router,
            config,
            platformSignIn: config.platformSignIn,
            limiters,
            ops,
            parseBody,
            buildAuthResponse,
            createSessionAndTokens,
            applyTransformHook
        });
    }

    return router;
}
