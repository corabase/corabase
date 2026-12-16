/**
 * Route guards: `requireAuth`, `requireAdmin`, `requireRole`, `requireScope`.
 *
 * One implementation of each. `@corabase/server` re-exports these same
 * functions, so a guard behaves the same whichever entry it was imported from.
 *
 * They decide access from the identity a Corabase auth middleware resolved,
 * and carry no crypto of their own, which is what lets this module run on a
 * host with no Node built-ins:
 *
 * 1. A caller is on the context: judge them (role, scope).
 * 2. The middleware resolved the request as anonymous: 401.
 * 3. Nothing resolved it (a route mounted outside the server's route groups):
 *    `requireAuth`, `requireAdmin` and `requireRole` verify the bearer token
 *    with the verifier the Node host installed (`./caller-verifier`), which
 *    uses the request's own backend first and the process default second.
 *    `requireScope` verifies nothing: it refuses with 401 and names
 *    `requireAuth`.
 * 4. Nothing can verify a token here, on an edge host or in a process with no
 *    signing key configured: 500 `AUTH_MIDDLEWARE_MISSING`. That is a wiring
 *    problem, and a 401 would send whoever is debugging it to check a token
 *    nobody looked at.
 *
 * Inside the functions router the identity is always resolved before any
 * handler, so only steps 1 and 2 ever run there.
 *
 * @module
 */
import type { Context, MiddlewareHandler } from "hono";
import type { HonoEnv } from "../api/types";
import { ApiError } from "../api/errors";
import { refuse } from "../api/refuse";
import { getUser, isAdmin, getRoles, identityResolved, hasScope, getApiKey } from "./context";
import { callerVerifier } from "./caller-verifier";
import { scopeGuardProblem } from "../auth/admin-roles";
import { processAccessControl } from "../auth/access-default";

/**
 * The answer to "a guard ran, no middleware had resolved anything, and nothing
 * here can verify a token".
 *
 * Deliberately a 500 and not a 401. A 401 tells the caller their credential is
 * the problem, and here the caller's credential was never looked at — sending
 * them to check their token is sending them to the one place the answer is not.
 */
function unresolvedIdentity(): ApiError {
    return new ApiError(500, "AUTH_MIDDLEWARE_MISSING",
        "This route's identity was never resolved: no Corabase auth middleware ran " +
        "before the guard, and no token verifier is configured in this process. A function " +
        "loaded from the functions directory always has one. This usually means the Hono app " +
        "was mounted onto your own server directly, bypassing the functions router, on a host " +
        "with no backend and no configureJwt().");
}

/** Whether a token on this request could be verified, by the request's backend or the process default. */
function canVerify(c: Context<HonoEnv>): boolean {
    return callerVerifier()?.canVerify(c) ?? false;
}

/**
 * Find the caller: the one a middleware resolved, or, where none ran, the one
 * the bearer token names. The `Response` is the refusal to send.
 */
async function identify(c: Context<HonoEnv>): Promise<"identified" | Response> {
    if (getUser(c)) return "identified";
    if (identityResolved(c)) return refuse(c, ApiError.unauthenticated("Authentication required"));
    const verifier = callerVerifier();
    if (!verifier || !verifier.canVerify(c)) return refuse(c, unresolvedIdentity());
    const outcome = await verifier.verify(c);
    if (outcome !== "verified") return outcome;
    return getUser(c) ? "identified" : refuse(c, ApiError.unauthenticated("Authentication required"));
}

/**
 * Reject anonymous callers with 401.
 *
 * Put it in the route's own middleware slot rather than `app.use("/*", …)`:
 * `use()` covers only the routes declared *below* it, so a route appended later
 * — by you, months from now, at the bottom of the file — is silently
 * unprotected. The per-route form cannot drift that way.
 *
 * @example
 * ```ts
 * app.post("/", requireAuth, async (c) => {
 *     const user = getUser(c)!;  // guaranteed by the guard
 *     return c.json({ uid: user.uid });
 * });
 * ```
 */
export const requireAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
    const identified = await identify(c);
    return identified === "identified" ? next() : identified;
};

/**
 * Reject callers without the `admin` role with 403.
 *
 * Finds the caller as {@link requireAuth} does, so it answers 401 for an
 * anonymous caller on its own. Writing `requireAuth, requireAdmin` keeps the
 * two failures readable at the route: 401 "who are you", 403 "not you".
 *
 * Prefer {@link requireScope} for anything an app declares a scope for: a
 * scope can be granted to a narrower role and to a key, and `admin` cannot.
 */
export const requireAdmin: MiddlewareHandler<HonoEnv> = async (c, next) => {
    const identified = await identify(c);
    if (identified !== "identified") return identified;
    if (!isAdmin(c)) return refuse(c, ApiError.forbidden("Admin privileges required for this operation"));
    return next();
};

/**
 * Reject callers holding none of the named roles with 403.
 *
 * Any of them, not all — require several by chaining the guard twice. Naming no
 * role at all is a programming error and throws at module load rather than at
 * request time, because `requireRole()` with an empty list would otherwise read
 * as a guard while admitting everyone.
 *
 * @example
 * ```ts
 * app.post("/publish", requireAuth, requireRole("editor", "admin"), handler);
 * ```
 */
export function requireRole(...roles: string[]): MiddlewareHandler<HonoEnv> {
    if (roles.length === 0) {
        throw new Error(
            "requireRole() needs at least one role. An empty list would admit every " +
            "signed-in caller while reading as a restriction."
        );
    }

    const allowed = new Set(roles);
    return async (c, next) => {
        const identified = await identify(c);
        if (identified !== "identified") return identified;
        if (!getRoles(c).some(role => allowed.has(role))) {
            return refuse(c, ApiError.forbidden(`This operation requires one of these roles: ${roles.join(", ")}`));
        }
        return next();
    };
}

/**
 * Reject callers who do not hold `scope` with 403.
 *
 * `scope` is a built-in scope or one the app declares under `auth.scopes` on
 * the users collection. A name nobody could hold — not a scope name, a typo of
 * a built-in one (`data:raed`) — throws as the function loads; an app scope
 * the backend does not declare is answered `500 SCOPE_NOT_DECLARED`. `target` narrows it to one resource — a key holding
 * `project:deploy:p1` passes `requireScope("project:deploy", c => c.req.param("project"))`
 * for `p1` only — and may be read from the request.
 *
 * A signed-in person holds every app scope, so for a person this is no
 * authorization at all: it narrows API keys and tokens. Decide whether the
 * person may act in the handler, as you would without it.
 *
 * A guard, not an authenticator: it judges the caller an auth middleware (or
 * {@link requireAuth} in front of it) identified, and a request with no caller
 * is refused as unauthenticated, not as unscoped.
 *
 * @example
 * ```ts
 * app.post("/deploy/:project", requireAuth, requireScope("project:deploy", c => c.req.param("project")), handler);
 * ```
 */
export function requireScope(
    scope: string,
    target?: string | ((c: Context<HonoEnv>) => string | undefined)
): MiddlewareHandler<HonoEnv> {
    // Refused as the route is registered — in a function file, as the backend
    // loads it — as an unknown scope in `auth.roles` is refused at boot: a
    // guard no caller could ever pass is a mistake in the code.
    const problem = scopeGuardProblem(scope, typeof target === "string" ? target : undefined);
    if (problem) throw new Error(problem);
    return async (c, next) => {
        if (!getUser(c)) return refuse(c, noCallerRefusal(c));
        // An app scope is declared per backend, so only the one answering can
        // say whether it exists. One it does not declare nobody holds, an
        // administrator neither: a server mistake, said as one.
        const declared = (c.get("services")?.access ?? processAccessControl).model.scopes;
        const undeclared = scopeGuardProblem(scope, undefined, Object.keys(declared));
        if (undeclared) return refuse(c, new ApiError(500, "SCOPE_NOT_DECLARED", undeclared));
        const resolvedTarget = typeof target === "function" ? target(c) : target;
        if (!hasScope(c, scope, resolvedTarget)) return refuse(c, scopeMissing(c, scope, resolvedTarget));
        return next();
    };
}

/**
 * The refusal for a guard that found no caller.
 *
 * `requireScope` judges the caller an auth middleware identified and verifies
 * no token itself. A request that sent a credential to a route where no auth
 * middleware ran never had it read, and "Authentication required" would send
 * whoever holds a valid session to check it, so this names the wiring instead.
 */
function noCallerRefusal(c: Context<HonoEnv>): ApiError {
    if (!identityResolved(c) && !canVerify(c)) return unresolvedIdentity();
    if (c.req.header("authorization") !== undefined && c.get("driver") === undefined) {
        return ApiError.unauthenticated(
            "Authentication required: this request carries a credential, but nothing on this route verified it. " +
            "requireScope judges the caller an auth middleware identified; put requireAuth in front of it — " +
            "app.post(path, requireAuth, requireScope(scope), handler)."
        );
    }
    return ApiError.unauthenticated("Authentication required");
}

/**
 * The refusal for a missing scope, worded for whoever is holding the
 * credential. `details.requiredScope` names it for clients that branch.
 */
export function scopeMissing(c: Context<HonoEnv>, scope: string, target?: string): ApiError {
    const wanted = target !== undefined ? `${scope}:${target}` : scope;
    const message = getApiKey(c) !== undefined
        ? `This API key does not hold the "${wanted}" scope. Create a key that includes it.`
        : c.get("scopes")
            ? `This token does not hold the "${wanted}" scope. Reconnect and grant it.`
            : `Your account does not hold the "${wanted}" scope. A role that lists it (auth.roles on the users table) grants it; the admin role holds every scope.`;
    return new ApiError(403, "SCOPE_MISSING", message, { requiredScope: wanted });
}
