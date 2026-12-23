/**
 * Is the person asking the account's owner, or only somebody holding one of
 * its sessions?
 *
 * A session can be stolen: a copied token, a browser left open. What hands the
 * account over for good, or gives access that outlives the session, asks for
 * something the session's holder may not have. That is the current password,
 * or a sign-in of the last few minutes, which the owner can repeat and a thief
 * cannot. {@link createAccountProof} is the door every such route goes through.
 *
 * @module
 */

import type { Context, MiddlewareHandler } from "hono";
import { ApiError } from "../api/errors";
import type { HonoEnv } from "../api/types";
import { resolveAuthHooks, type AuthHooks } from "./auth-hooks";
import { sayWhenToComeBack } from "./imported-hash-check";
import type { AuthRepository, UserData } from "./interfaces";
import type { AccessTokenPayload } from "./jwt";
import { createAuthLimiters, type AuthLimiters, type NamedRateLimiterOptions } from "./rate-limiter";

/** How old a sign-in may be to stand for the person themselves. */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/**
 * Guesses at one account's password, per account and not per address, which is
 * the attacker's to change. One allowance for every route that takes the
 * current password, so that none of them is ten more guesses.
 */
export const CURRENT_PASSWORD_LIMIT: NamedRateLimiterOptions = {
    name: "auth-change-password",
    windowMs: 15 * 60 * 1000,
    limit: 10,
    keyGenerator: (c, callerAddress) => `change-password:${(c.get("user") as { uid?: string } | undefined)?.uid ?? callerAddress()}`,
    message: "Too many attempts at this account's password, please try again later."
};

/**
 * What a refused caller is asked for, in the refusal's `details`: the
 * account's current password, or a new sign-in.
 */
export interface ReauthenticationDetails {
    needs: "password" | "recent_sign_in";
}

/** What one act asks of the person. */
export interface ProofRule {
    /** The act, to end "… to": "approve this device". Read by the person. */
    action: string;
    /**
     * A recent sign-in is enough on an account with a password too.
     *
     * For an act people do right after signing in, where asking for the
     * password again would only repeat it. Left out where the act could be
     * used to take the account over: a session stolen in its first minutes
     * must be worth no more there than any other.
     */
    recentSignInIsEnough?: boolean;
    /**
     * A device sign-in counts as one. It was approved by somebody who had just
     * shown who they are, but from another session, so it never counts for an
     * act that would let one approval lead to the next.
     */
    deviceSignInCounts?: boolean;
}

/**
 * Refuse unless the caller has just shown who they are, by {@link ProofRule}.
 *
 * The caller holds a verified factor to the session's level itself, before
 * this: a code is asked for by signing in again, not here.
 *
 * @throws ApiError 401 `INVALID_CREDENTIALS` for a wrong password
 * @throws ApiError 403 `REAUTHENTICATION_REQUIRED`, with {@link ReauthenticationDetails}
 */
export async function assertReauthenticated(opts: {
    authRepo: Pick<AuthRepository, "listRefreshTokensForUser">;
    ops: { verifyPassword(password: string, hash: string): Promise<boolean> };
    user: Pick<UserData, "id" | "passwordHash">;
    session: Pick<AccessTokenPayload, "sid">;
    password: string | undefined;
    rule: ProofRule;
}): Promise<void> {
    const { authRepo, ops, user, session, password, rule } = opts;
    if (user.passwordHash && password) {
        if (!(await ops.verifyPassword(password, user.passwordHash))) {
            throw ApiError.unauthorized("Current password is incorrect", "INVALID_CREDENTIALS");
        }
        return;
    }
    if (!user.passwordHash || rule.recentSignInIsEnough) {
        if (await signedInRecently(authRepo, user.id, session.sid, rule.deviceSignInCounts === true)) return;
    }
    // Read by people using an app built before this was asked for, which shows
    // the sentence and has no field for a password.
    if (!user.passwordHash) {
        throw reauthenticationRequired(
            `Sign out and sign in again to ${rule.action}. A sign-in counts for 10 minutes.`,
            { needs: "recent_sign_in" }
        );
    }
    throw reauthenticationRequired(
        rule.recentSignInIsEnough
            ? `Enter your current password, or sign out and sign in again, to ${rule.action}. A sign-in counts for 10 minutes.`
            : `Enter your current password to ${rule.action}. If this app does not ask for it, the app needs an update.`,
        { needs: "password" }
    );
}

function reauthenticationRequired(message: string, details: ReauthenticationDetails): ApiError {
    return new ApiError(403, "REAUTHENTICATION_REQUIRED", message, details, true);
}

/**
 * Whether this session began with a sign-in of the last
 * {@link RECENT_SIGN_IN_MS}.
 *
 * Read off the stored session, whose start a refresh carries over unchanged;
 * the access token's own `iat` moves with every refresh. A session that says
 * nothing about its start is not recent. Nor is one that says it starts later
 * than another server's clock could be ahead of this one's: it would count
 * until then, and ten minutes more.
 */
async function signedInRecently(
    authRepo: Pick<AuthRepository, "listRefreshTokensForUser">,
    uid: string,
    sid: string | undefined,
    deviceSignInCounts: boolean
): Promise<boolean> {
    if (!sid) return false;
    const row = (await authRepo.listRefreshTokensForUser(uid)).find(token => token.sessionId === sid);
    if (!row?.sessionStartedAt || (row.method === "device" && !deviceSignInCounts)) return false;
    return Math.abs(Date.now() - row.sessionStartedAt.getTime()) <= RECENT_SIGN_IN_MS;
}

/** The proof the routes of one backend ask for. */
export interface AccountProof {
    /** {@link CURRENT_PASSWORD_LIMIT}, for a route that judges a password itself. Mounted behind the session. */
    attempts: MiddlewareHandler<HonoEnv>;
    /**
     * Let the request on when the signed-in person has just shown who they
     * are: with the second factor where the account has one (`AAL2_REQUIRED`),
     * and by `rule`, with the body's `password`.
     *
     * A guest passes. Nobody can sign in as one, so it has nothing to show.
     */
    require(rule: ProofRule & {
        /** Whether this request already carries its proof. */
        unless?: (c: Context<HonoEnv>, session: AccessTokenPayload) => Promise<boolean>;
        /** Never read a password from this route's body, whose `password` may be somebody else's field. */
        bodyIsNotOurs?: boolean;
        /** A session that presented the account's second factor needs nothing more. */
        secondFactorIsEnough?: boolean;
    }): MiddlewareHandler<HonoEnv>;
}

/**
 * Build the proof for one backend: over its accounts, its password check and
 * its count of guesses. `limiters` is the backend's own, so that a guess here
 * and one at `/auth/change-password` are counted together.
 */
export function createAccountProof(opts: {
    authRepo: Pick<AuthRepository, "getUserById" | "listRefreshTokensForUser"> & Partial<Pick<AuthRepository, "hasVerifiedMfaFactors">>;
    hooks?: AuthHooks;
    limiters?: Pick<AuthLimiters, "named">;
}): AccountProof {
    const { authRepo } = opts;
    const ops = resolveAuthHooks(opts.hooks);
    const attempts = (opts.limiters ?? createAuthLimiters()).named(CURRENT_PASSWORD_LIMIT);

    return {
        attempts,
        require: ({ unless, bodyIsNotOurs, secondFactorIsEnough, ...rule }) => async (c, next) => {
            const session = c.get("user") as AccessTokenPayload | undefined;
            if (!session) {
                throw ApiError.unauthorized("Not authenticated");
            }
            const user = await authRepo.getUserById(session.uid);
            if (!user) {
                throw ApiError.notFound("User not found");
            }
            if (user.isAnonymous) return next();
            if (await authRepo.hasVerifiedMfaFactors?.(user.id)) {
                if (session.aal !== "aal2") {
                    throw ApiError.forbidden(
                        `This account has two-factor authentication on. Sign in again with your second factor to ${rule.action}.`,
                        "AAL2_REQUIRED"
                    );
                }
                if (secondFactorIsEnough) return next();
            }
            if (await unless?.(c, session)) return next();

            const password = bodyIsNotOurs ? undefined : await passwordOf(c);
            const judge = async () => {
                try {
                    await assertReauthenticated({ authRepo, ops, user, session, password, rule });
                } catch (error) {
                    sayWhenToComeBack(error, c);
                    throw error;
                }
                await next();
            };
            // Counted only when there is a guess to count.
            return password && user.passwordHash ? attempts(c, judge) : judge();
        }
    };
}

/** The body's `password`, if it has one. What else is wrong with the body is the handler's to say. */
async function passwordOf(c: Context<HonoEnv>): Promise<string | undefined> {
    const body: unknown = await c.req.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || !("password" in body) || body.password === undefined) return undefined;
    if (typeof body.password !== "string" || body.password.length > 1024) {
        throw ApiError.badRequest("password: must be a string of at most 1024 characters", "INVALID_INPUT");
    }
    return body.password || undefined;
}
