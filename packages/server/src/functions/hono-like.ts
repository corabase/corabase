import { Hono, type Env } from "hono";

/**
 * Duck-type check for Hono apps.
 *
 * Not `instanceof Hono`: a project's own `hono` and the copy this package
 * resolves are often different installs, which do not share a prototype, so
 * `instanceof` answers false for a perfectly good app. Every Hono instance has
 * `.fetch()` and `.routes`.
 *
 * Node-free: `defineFunction` uses it, and it is exported from the portable
 * `@corabase/server/functions` entry point.
 */
export function isHonoLike(obj: unknown): boolean {
    if (!obj || typeof obj !== "object") return false;
    const record = obj as Record<string, unknown>;
    return typeof record.fetch === "function" && Array.isArray(record.routes);
}

/**
 * An app, as `route()` of this copy of hono has to be given it.
 *
 * `route()` leaves an app's errors to the server unless the app set an
 * `onError`, which it tells by comparing the app's handler with its own
 * default. An app from another copy of hono carries *that* copy's default,
 * reads as having set one, and answers every `throw new ApiError(409, …)` as a
 * plain-text 500. Its routes are handed over in an app of this copy instead.
 *
 * For mounting only: the result answers nothing itself.
 */
export function mountableApp<E extends Env>(app: Hono<E>): Hono<E> {
    if (setsOnError(app)) return app;
    const own = new Hono<E>();
    own.routes = app.routes;
    return own;
}

/** Whether an app's error handler is anything but the default of the hono it was built with. */
function setsOnError(app: object): boolean {
    // The class at the root, not a subclass that sets a handler as it is built.
    let root: unknown = app.constructor;
    for (;;) {
        const parent: unknown = typeof root === "function" ? Object.getPrototypeOf(root) : undefined;
        if (typeof parent !== "function" || parent.prototype === undefined) break;
        root = parent;
    }
    if (typeof root !== "function") return true;
    try {
        const untouched: unknown = Reflect.construct(root, []);
        return typeof untouched !== "object" || untouched === null
            || Reflect.get(untouched, "errorHandler") !== Reflect.get(app, "errorHandler");
    } catch {
        return true;
    }
}
