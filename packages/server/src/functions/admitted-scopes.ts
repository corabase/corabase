import type { Hono } from "hono";
import type { HonoEnv } from "../api/types";

/**
 * Where a function app carries the scopes that admit a key to it without
 * `functions:invoke` (`defineFunction(…, { admitScopes })`).
 *
 * A registered symbol on the app rather than a module-level map: a bundle and
 * the server may hold two copies of this package, and the scope guard runs in
 * the server's.
 */
const ADMITTED_SCOPES = Symbol.for("corabase.function.admitScopes");

/** Record on `app` the scopes that admit a key to it. */
export function declareAdmittedScopes(app: Hono<HonoEnv>, scopes: readonly string[]): Hono<HonoEnv> {
    if (scopes.length > 0) Object.defineProperty(app, ADMITTED_SCOPES, { value: [...scopes] });
    return app;
}

/** The scopes that admit a key to `app`: what it declared, or none. */
export function admittedScopesOf(app: object): readonly string[] {
    const declared: unknown = Reflect.get(app, ADMITTED_SCOPES);
    return Array.isArray(declared) ? declared.filter((scope): scope is string => typeof scope === "string") : [];
}
