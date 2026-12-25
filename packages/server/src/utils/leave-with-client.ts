/**
 * A request that waits for a database connection stops waiting when its client
 * goes away. The driver does it (`leave-with-client.ts` of
 * `@corabase/server-postgres`), and only for the routes that ask here, which
 * read. A write is made whoever is there to hear of it: nobody could tell a
 * service that posts and hangs up, or a tab closed right after Save, that it was
 * not. So is what an application's own code began, a function or a webhook it
 * receives.
 */
import type { Context } from "hono";
import type { HonoEnv } from "../api/types";

/**
 * What a driver scoped to one request offers, by its global name: a bundle
 * carries its own driver, which may be older than this server.
 */
export const LEAVES_WITH_CLIENT: unique symbol = Symbol.for("corabase.db.leavesWithClient");

/**
 * Tell `driver`, scoped to one request, how to learn that its client has gone,
 * or, without a `signal`, to finish whatever becomes of it. One that has no use
 * for it is left alone.
 */
export function tellOfClient(driver: object | undefined, signal?: () => AbortSignal): void {
    const told: unknown = driver && Reflect.get(driver, LEAVES_WITH_CLIENT);
    if (typeof told === "function") Reflect.apply(told, driver, [signal]);
}

/** {@link tellOfClient} for the driver of the request `c`: that it `may` leave, or no longer. */
export function leaveWithClient(c: Context<HonoEnv>, may = true): void {
    tellOfClient(c.get("driver"), may ? () => c.req.raw.signal : undefined);
}
