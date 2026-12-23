import type { AuthRepository } from "./interfaces";
import type { AccessTokenPayload } from "./jwt";
import { logger } from "../utils/logger";
import { ApiError, isDataException } from "../api/errors";

/**
 * Has this access token been revoked?
 *
 * Everything that ends every session a user holds — a password change or reset
 * of any kind, and `DELETE /auth/sessions` — goes through
 * {@link revokeAllSessions}, which stamps a `tokensValidAfter` watermark on the
 * user. It also deletes refresh-token rows, which is what made the gap easy to
 * miss: the session really is gone, and the *refresh* path really does check
 * the watermark — so signing out looked like it worked.
 *
 * The access token was untouched. It is a bearer credential that nothing
 * consulted a database about, so it stayed valid for its full lifetime after
 * every one of those actions. "Sign out everywhere" left the stolen token
 * working; so did changing your password because you thought it had leaked.
 *
 * The watermark had exactly one read in the repository, on refresh. This adds
 * the other one.
 *
 * ## Cost
 *
 * One indexed lookup per request, on the paths that already make one. The
 * adapter re-reads roles for every authenticated request; the admin routes now
 * do too. Both call this with the row they were already fetching in mind — a
 * repository that wants to serve both from one query is free to cache
 * internally, but nothing here assumes it.
 *
 * ## Failure
 *
 * Fails **open**, deliberately, and this is the one place in the auth stack
 * where that is right. The watermark is an extra revocation signal layered over
 * a token that has already been verified — signature, expiry and purpose all
 * checked. Refusing every request when the database is unreachable would turn a
 * transient outage into a total sign-out of an entire deployment, and the
 * attacker this protects against needs to have already stolen a live token. The
 * failure is logged at warn so it is visible rather than silent.
 */
export async function isAccessTokenRevoked(
    authRepo: Pick<AuthRepository, "getTokensValidAfter">,
    payload: Pick<AccessTokenPayload, "uid" | "iat">
): Promise<boolean> {
    // A repository that does not implement the watermark cannot revoke, and
    // says so by absence. Nothing to check.
    if (typeof authRepo.getTokensValidAfter !== "function") return false;

    // A token with no `iat` cannot be placed relative to the watermark. Tokens
    // minted before `iat` was carried through verification are in this class,
    // and they expire on their own; treating them as revoked would sign out
    // every live session on deploy.
    if (typeof payload.iat !== "number") return false;

    let validAfter: Date | null;
    try {
        validAfter = await authRepo.getTokensValidAfter(payload.uid);
    } catch (error) {
        logger.warn("[Auth] Could not read the token revocation watermark; allowing the request", {
            uid: payload.uid,
            error
        });
        return false;
    }

    // `iat` is whole seconds and the watermark is a millisecond timestamp, so
    // within the watermark's own second the two cannot be ordered. Such a token
    // is let through: it may be the one a password change just handed back, or
    // a sign-in right after it. One issued just before is still refused where
    // it names its session ({@link judgeAccessToken}), whose row is gone.
    return issuedBefore(payload, validAfter);
}

/**
 * The repository reads {@link judgeAccessToken} may make. All optional: a
 * repository answers what it can, and the judge says what it could not ask.
 */
export type AccessJudgeRepository = Partial<Pick<AuthRepository,
    "getAccountAccessState" | "getUserWithRoles" | "getTokensValidAfter">>;

/**
 * Why an access token that verifies is not honoured.
 *
 * - `revoked`: issued before the account's revocation watermark — a sign-out
 *   everywhere, a password change or reset.
 * - `session-revoked`: its own sign-in was ended — `POST /auth/logout`, or
 *   `DELETE /auth/sessions/:id` from another device. Needs the token's `sid`.
 * - `account-deleted`: the account it names no longer exists.
 * - `account-disabled`: an administrator switched the account off.
 */
export type AccessTokenRefusal = "revoked" | "session-revoked" | "account-deleted" | "account-disabled";

export type AccessTokenVerdict =
    | {
        live: true;
        /**
         * The account's roles now, or `undefined` when the repository could
         * not say (it reads neither the account nor its roles).
         */
        roles?: string[];
        /** The account's address now, where the repository could say. */
        email?: string;
    }
    | { live: false; refusal: AccessTokenRefusal };

/**
 * Is the account behind this verified access token still the one that may use
 * it — and with which roles?
 *
 * A verified signature says who the token was minted for, an hour ago at
 * most. This asks the database what has happened to that account since. Every
 * door that honours an access token — the data plane, the admin gates, the
 * realtime socket — asks it here, so they cannot disagree about it.
 *
 * They did. A deleted account read as "not revoked": the watermark lives on
 * the user row, so once the row was gone there was no watermark, and the
 * roles lookup answered `[]` rather than "nobody". A token its owner had
 * revoked came back to life when an administrator deleted the account, as an
 * authenticated principal with that uid, for the rest of its lifetime. MCP
 * refresh and personal API keys already treated a missing account as revoked;
 * the main door did not.
 *
 * Throws when the repository does. Unlike the watermark read on its own, this
 * one decides the roles a request runs with, so a failure is a refusal (the
 * callers answer 503) rather than a guess.
 *
 * Except one failure that is an answer: the store refusing the uid as a value
 * its id column cannot hold — `u1` against a UUID key. That names no account,
 * exactly as a well-formed id nobody has does, so it is `account-deleted` and
 * the caller answers 401. Answered as a failure it was a 503 asking the
 * client to try again, which it would do forever.
 */
export async function judgeAccessToken(
    authRepo: AccessJudgeRepository,
    payload: Pick<AccessTokenPayload, "uid" | "iat" | "sid">
): Promise<AccessTokenVerdict> {
    try {
        return await readAccessVerdict(authRepo, payload);
    } catch (error: unknown) {
        if (isDataException(error)) return { live: false, refusal: "account-deleted" };
        throw error;
    }
}

async function readAccessVerdict(
    authRepo: AccessJudgeRepository,
    payload: Pick<AccessTokenPayload, "uid" | "iat" | "sid">
): Promise<AccessTokenVerdict> {
    let roles: string[] | undefined;
    let email: string | null | undefined;
    let validAfter: Date | null = null;

    if (typeof authRepo.getAccountAccessState === "function") {
        const state = await authRepo.getAccountAccessState(payload.uid, payload.sid);
        if (!state) return { live: false, refusal: "account-deleted" };
        if (state.disabled) return { live: false, refusal: "account-disabled" };
        roles = state.roles;
        email = state.email;
        validAfter = state.tokensValidAfter;
        // Only an explicit `false`: a token minted before `sid` existed, or a
        // store that cannot group sessions, is judged by the watermark alone.
        if (payload.sid && state.sessionActive === false) return { live: false, refusal: "session-revoked" };
        // The store has compared the session's start with the mark, both on its
        // own clock. The token's date is from the clock of whichever server
        // signed it: one running behind would sign tokens that a sign-out
        // before them had already ended.
        if (payload.sid && state.sessionActive === true) return { live: true, roles, ...(email ? { email } : {}) };
    } else {
        if (typeof authRepo.getUserWithRoles === "function") {
            const account = await authRepo.getUserWithRoles(payload.uid);
            if (!account) return { live: false, refusal: "account-deleted" };
            if (account.user.disabled) return { live: false, refusal: "account-disabled" };
            roles = account.roles;
            email = account.user.email;
        }
        if (typeof authRepo.getTokensValidAfter === "function") {
            validAfter = await authRepo.getTokensValidAfter(payload.uid);
        }
    }

    if (issuedBefore(payload, validAfter)) return { live: false, refusal: "revoked" };
    return { live: true, roles, ...(email ? { email } : {}) };
}

/**
 * The 401 a door answers an access token with when {@link judgeAccessToken}
 * refuses it — one wording and one code for each reason, wherever the token
 * was presented.
 *
 * `SESSION_REVOKED` for a token whose session or account is gone: the client
 * SDK answers it with a refresh, which the refresh route refuses for the same
 * reason, and the client signs out. `ACCOUNT_DISABLED` for an account an
 * administrator switched off, which no refresh can mend.
 */
export function accessTokenRefusalError(refusal: AccessTokenRefusal): ApiError {
    switch (refusal) {
        case "account-disabled":
            return ApiError.unauthorized("This account has been disabled", "ACCOUNT_DISABLED");
        case "account-deleted":
            return ApiError.unauthorized("This account no longer exists", "SESSION_REVOKED");
        case "revoked":
        case "session-revoked":
            return ApiError.unauthorized("Session has been revoked", "SESSION_REVOKED");
    }
}

/**
 * For an act that outlives the session it came from: refuse, and take back what
 * it wrote with `undo`, when the session was ended since the request was judged.
 *
 * Asked after the write. What ends the sessions either is seen here, or runs
 * after this and finds what was written.
 */
export async function assertNotEndedMeanwhile(
    authRepo: AccessJudgeRepository,
    session: Pick<AccessTokenPayload, "uid" | "iat" | "sid">,
    undo: () => Promise<unknown>
): Promise<void> {
    const verdict = await judgeAccessToken(authRepo, session);
    if (verdict.live) return;
    await undo();
    throw accessTokenRefusalError(verdict.refusal);
}

/** The watermark comparison {@link isAccessTokenRevoked} and the judge share. */
function issuedBefore(payload: Pick<AccessTokenPayload, "iat">, validAfter: Date | null): boolean {
    // A token with no `iat` cannot be placed relative to the watermark; it
    // expires on its own. See `isAccessTokenRevoked`.
    if (!validAfter || typeof payload.iat !== "number") return false;
    return payload.iat < Math.floor(validAfter.getTime() / 1000);
}

/**
 * End every session this user holds, on every device.
 *
 * Two writes, because each covers what the other cannot. Deleting the refresh
 * rows ends the sessions that exist at this instant, and on a repository
 * without the watermark it is the only revocation there is. The watermark
 * voids what the delete cannot see: a refresh already in flight that inserts
 * its rotated token a moment after the delete ran, and every access token
 * already handed out, which {@link isAccessTokenRevoked} refuses from here on.
 * It is stamped first, so that a sign-in whose row lands after the delete finds
 * the stamp when it looks ({@link sessionsStillStand}).
 *
 * The watermark write does not fail the caller. By the time it runs the
 * credential has usually already changed, so a 500 would tell someone their password did not change when it did. It is logged, because
 * a failure here leaves access tokens working until they expire.
 *
 * A sign-in link or an email code still in the inbox is a session waiting to be
 * opened, and goes before everything else: one spent before this ran is of a
 * sign-in that finds the stamp.
 *
 * And a change of address still waiting on its link is cancelled
 * ({@link cancelEmailChange}), after the sessions so that none of them can ask
 * for another. Following that link needs no session, so one asked for from a
 * stolen session would otherwise move the account to the thief's inbox after
 * its owner had signed everyone out. A failure here does fail the caller: what
 * it would leave behind outlives every token.
 */
export async function revokeAllSessions(
    authRepo: SessionEndingRepository,
    uid: string,
    options: SessionEndingOptions = {}
): Promise<void> {
    await authRepo.deleteAllMagicLinkTokensForUser?.(uid);
    try {
        await authRepo.setTokensValidAfter?.(uid, new Date(), true);
    } catch (error) {
        logger.warn("[Auth] Could not write the token revocation watermark; access tokens issued before now stay valid until they expire", {
            uid,
            error
        });
    }
    await authRepo.deleteAllRefreshTokensForUser(uid);
    if (!options.keepEmailChange) await cancelEmailChange(authRepo, uid);
}

/**
 * Whether the account's sessions have been left alone since this was called:
 * the question a sign-in asks after it has stored its session, about the time
 * since before it judged what it was presented.
 *
 * A session is stored a moment after its credential is accepted, and everything
 * may be ended in between. The marks are compared with each other and never
 * with this process's clock, which another process's may be ahead of.
 */
export async function sessionsStillStand(
    authRepo: Pick<AuthRepository, "getTokensValidAfter">,
    uid: string
): Promise<() => Promise<boolean>> {
    const mark = async () => (await authRepo.getTokensValidAfter?.(uid))?.getTime();
    const before = await mark();
    return async () => await mark() === before;
}

/** How {@link revokeAllSessions} treats what is not a session. */
interface SessionEndingOptions {
    /**
     * Leave a change of address waiting: its link is what is being followed,
     * and the caller applies it next.
     */
    keepEmailChange?: boolean;
}

/** How {@link replaceUserPassword} writes. */
interface PasswordReplacementOptions extends SessionEndingOptions {
    /** Only while this is still the stored hash: the one the caller judged. */
    replacing?: string;
}

/** What {@link revokeAllSessions} writes through. */
type SessionEndingRepository = Pick<AuthRepository,
    "deleteAllRefreshTokensForUser" | "deleteAllMagicLinkTokensForUser" | "setTokensValidAfter" | "getPendingEmailChange" | "setPendingEmailChange">;

/**
 * Cancel a change of address waiting on its confirm link. Returns whether
 * there was one.
 *
 * Written only when there is one to cancel: a users table without the columns
 * refuses the write, and has nothing pending.
 */
export async function cancelEmailChange(
    authRepo: Pick<AuthRepository, "getPendingEmailChange" | "setPendingEmailChange">,
    uid: string
): Promise<boolean> {
    if (typeof authRepo.setPendingEmailChange !== "function") return false;
    if (typeof authRepo.getPendingEmailChange === "function" && !(await authRepo.getPendingEmailChange(uid))) return false;
    await authRepo.setPendingEmailChange(uid, null);
    return true;
}

/**
 * Replace a user's password and end every session they hold.
 *
 * The one way a password hash is written over an existing account. A new
 * password is what someone sets when they believe the old one — or a session
 * signed in with it — is in someone else's hands, so a password change that
 * leaves those sessions alive does not do the thing it was done for.
 *
 * It used to be a pair of lines repeated after each `updatePassword`, and it
 * reached the two self-service routes and none of the admin ones: an
 * administrator resetting a phished account left the attacker's refresh token
 * minting access tokens for the rest of its lifetime.
 * `test/password-change-revokes-sessions.test.ts` holds every route that sets a
 * password to this, and fails if anything but this function calls
 * `updatePassword`.
 *
 * `null` removes the password instead, for the same reason and with the same
 * revocation: see `confirmAddressOwnership`.
 *
 * Resolves `false`, having done nothing, when `options.replacing` is no longer
 * the stored hash.
 */
export async function replaceUserPassword(
    authRepo: Pick<AuthRepository, "updatePassword"> & SessionEndingRepository
        & Partial<Pick<AuthRepository, "deleteAllPasswordResetTokensForUser">>,
    uid: string,
    passwordHash: string | null,
    options: PasswordReplacementOptions = {}
): Promise<boolean> {
    const written = options.replacing === undefined
        ? await authRepo.updatePassword(uid, passwordHash)
        : await authRepo.updatePassword(uid, passwordHash, options.replacing);
    if (written === false) return false;
    await revokeAllSessions(authRepo, uid, options);
    // A reset link still in someone's inbox would set the password again for
    // the rest of its hour — the one just replaced, perhaps because a link
    // went to the wrong place. Every outstanding one goes with the old password.
    await authRepo.deleteAllPasswordResetTokensForUser?.(uid);
    return true;
}

/**
 * Store the same password under a different hash, ending nothing: the one
 * write of a password hash that is not {@link replaceUserPassword}.
 *
 * It exists for an account imported with another system's bcrypt hash
 * (`POST /admin/users/import`), which the login route re-hashes to scrypt the
 * moment its holder proves the password. The password does not change, so
 * nobody who could sign in before is shut out after, and ending the account's
 * other sessions, or the reset links in its inbox, would punish the holder for
 * signing in. `newHash` must be a hash of the password just verified against
 * `oldHash`, never of a new one: a new password goes through
 * `replaceUserPassword`. Resolves `false` when `oldHash` is no longer stored.
 * `test/password-change-revokes-sessions.test.ts` holds this file as the only
 * caller of `updatePassword`.
 */
export async function rehashUserPassword(
    authRepo: Pick<AuthRepository, "updatePassword">,
    uid: string,
    oldHash: string,
    newHash: string
): Promise<boolean> {
    return await authRepo.updatePassword(uid, newHash, oldHash) !== false;
}
