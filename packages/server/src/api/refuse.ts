import type { Context } from "hono";
import type { HonoEnv } from "./types";
import { errorHandler, type ApiError } from "./errors";

/**
 * Answer a refusal with the canonical envelope, through the same formatter
 * every route uses.
 *
 * These middlewares used to hand-build `c.json({ error: { message, code } },
 * 401)` — seven near-copies of it, which is how they came to omit `requestId`
 * while every other error on the server carried it: the one string a bug report
 * quotes was missing from precisely the errors an app hits most. It also meant
 * a routine 401 (a client refreshing before it knows whether a session exists)
 * logged like an incident, because `ApiError.expected` never reached the
 * logger.
 *
 * `errorHandler` is *called* rather than thrown to. A throw only becomes an
 * envelope where an `onError` is registered, and these middlewares are mounted
 * by callers this package does not control — `defineFunction` hands users a
 * Hono app and invites them to put `requireAuth` on a route of it. Making the
 * status depend on the mount point would turn a 401 into a 500 for exactly
 * those callers. Calling the formatter directly gets the envelope with none of
 * that.
 */
export function refuse(c: Context<HonoEnv>, error: ApiError): Response {
    return errorHandler(error, c) as Response;
}
