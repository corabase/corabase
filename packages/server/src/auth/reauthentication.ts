/**
 * Is the person asking the account's owner, or only somebody holding one of
 * its sessions?
 *
 * A session can be stolen: a copied token, a browser left open. What hands the
 * account over for good asks for something the session's holder may not have.
 * That is the current password, or, on an account without one, a sign-in of
 * the last few minutes, which its owner can repeat and a thief cannot.
 *
 * @module
 */

import { ApiError } from "../api/errors";
import type { ResolvedAuthHooks } from "./auth-hooks";
import type { AuthRepository, UserData } from "./interfaces";
import type { AccessTokenPayload } from "./jwt";

/** How old a sign-in may be to stand for the person themselves. */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/**
 * What {@link assertReauthenticated} asks for, in the refusal's `details`:
 * the account's current password, or a new sign-in.
 */
export interface ReauthenticationDetails {
    needs: "password" | "recent_sign_in";
}

/**
 * Refuse unless the caller has just shown who they are.
 *
 * An account with a password is asked for it even right after a sign-in, so
 * that a session taken in its first minutes is worth no more than any other.
 *
 * The caller holds a verified factor to the session's level itself, before
 * this: a code is asked for by signing in again, not here.
 *
 * @throws ApiError 401 `INVALID_CREDENTIALS` for a wrong password
 * @throws ApiError 403 `REAUTHENTICATION_REQUIRED`, with {@link ReauthenticationDetails}
 */
export async function assertReauthenticated(opts: {
    authRepo: Pick<AuthRepository, "listRefreshTokensForUser">;
    ops: Pick<ResolvedAuthHooks, "verifyPassword">;
    user: Pick<UserData, "id" | "passwordHash">;
    session: Pick<AccessTokenPayload, "sid">;
    password: string | undefined;
}): Promise<void> {
    const { authRepo, ops, user, session, password } = opts;
    if (user.passwordHash) {
        if (!password) {
            // Read by people using an app built before the password was asked
            // for, which shows this sentence and has no field for it.
            throw reauthenticationRequired(
                "Enter your current password to change this account's email address. " +
                "If this app does not ask for it, the app needs an update.",
                { needs: "password" }
            );
        }
        if (!(await ops.verifyPassword(password, user.passwordHash))) {
            throw ApiError.unauthorized("Current password is incorrect", "INVALID_CREDENTIALS");
        }
        return;
    }
    if (!(await signedInRecently(authRepo, user.id, session.sid))) {
        throw reauthenticationRequired(
            "Sign out and sign in again, then change the email address within 10 minutes.",
            { needs: "recent_sign_in" }
        );
    }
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
 * nothing about its start is not recent. Neither is a device sign-in: it is
 * approved from another session, and proves only that there was one.
 */
async function signedInRecently(
    authRepo: Pick<AuthRepository, "listRefreshTokensForUser">,
    uid: string,
    sid: string | undefined
): Promise<boolean> {
    if (!sid) return false;
    const row = (await authRepo.listRefreshTokensForUser(uid)).find(token => token.sessionId === sid);
    if (!row?.sessionStartedAt || row.method === "device") return false;
    return Date.now() - row.sessionStartedAt.getTime() <= RECENT_SIGN_IN_MS;
}
