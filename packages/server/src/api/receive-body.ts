/**
 * Waiting for a request's body before its caller is judged.
 *
 * A request is one act, and it happens when all of it has arrived. Judged from
 * the headers alone, a caller keeps the answer for as long as the body takes,
 * which is theirs to decide: a session ended meanwhile, or a role taken away,
 * would not reach a request already open.
 *
 * Not for a route that streams its body (an upload, an app's own function):
 * this reads it whole, under the limit set in front of it.
 */

import type { Context, MiddlewareHandler } from "hono";
import type { HonoEnv } from "./types";

const received = new WeakSet<Request>();

/** Resolves once the body is here. It can be read again as if it had not been. */
export async function receiveBody(c: Context): Promise<void> {
    const { raw, method } = c.req;
    if (method === "GET" || method === "HEAD" || received.has(raw) || raw.bodyUsed || !raw.body) return;
    const whole = new Request(raw, { body: await raw.arrayBuffer() });
    received.add(whole);
    c.req.raw = whole;
}

/** {@link receiveBody} for a router, mounted in front of what judges its callers. */
export const bodyFirst: MiddlewareHandler<HonoEnv> = async (c, next) => {
    await receiveBody(c);
    return next();
};
