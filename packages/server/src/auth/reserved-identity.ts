/**
 * Which identities an auth adapter may answer with.
 *
 * `service`, `anonymous`, `anon` and `default` name callers who are not
 * accounts, and hooks, policies and the server itself trust `service` by that
 * name. An adapter passes on what an outside identity provider says, so a
 * token whose subject is `service` would otherwise act as the service key.
 */
import { isAnonymousUid, isReservedUserId, type AuthAdapter, type AuthenticatedUser } from "@corabase/types";
import { ApiError } from "../api/errors";
import { logger } from "../utils/logger";
import { safeCompare } from "./crypto-utils";
import { SERVICE_IDENTITY } from "./rls-scope";

/** Whether an adapter answered with the service identity for the service key it was given. */
export function isAdapterServiceKey(
    adapter: Pick<AuthAdapter, "serviceKey">,
    user: AuthenticatedUser | null,
    token: string | undefined
): boolean {
    return user?.uid === SERVICE_IDENTITY.uid
        && token !== undefined && Boolean(adapter.serviceKey) && safeCompare(token, adapter.serviceKey ?? "");
}

/**
 * The user an adapter answered with, when a request presenting `token` may act
 * as them. `service` only for the service key itself. `anonymous` and `anon`
 * are nobody, so `null`. Any other reserved uid is refused with a 401.
 */
export function admittedAdapterUser(
    adapter: Pick<AuthAdapter, "serviceKey">,
    user: AuthenticatedUser | null,
    token: string | undefined
): AuthenticatedUser | null {
    if (!user || !isReservedUserId(user.uid)) return user;
    if (isAdapterServiceKey(adapter, user, token)) return user;
    if (isAnonymousUid(user.uid)) return null;
    logger.warn(
        `[AUTH-ADAPTER] Refused a caller the auth adapter named "${user.uid}": that uid stands for a caller ` +
        "who is not an account. Answer with another uid, or, for a credential of your own servers, give it to " +
        "the adapter as `serviceKey`."
    );
    throw ApiError.unauthorized(`The user id "${user.uid}" is reserved, so no session can act as it.`);
}

/** {@link admittedAdapterUser} where a refused token is answered with `null`, as `verifyToken` answers one. */
export function admittedTokenUser(
    adapter: Pick<AuthAdapter, "serviceKey">,
    user: AuthenticatedUser | null,
    token: string
): AuthenticatedUser | null {
    try {
        return admittedAdapterUser(adapter, user, token);
    } catch (error) {
        if (error instanceof ApiError) return null;
        throw error;
    }
}
