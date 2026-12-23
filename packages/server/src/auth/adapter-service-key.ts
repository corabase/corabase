/**
 * One backend's view of an auth adapter the caller built.
 *
 * A backend whose adapter has no `serviceKey` mints a per-boot internal key and
 * has to tell the adapter about it, so the adapter and the socket recognise the
 * in-process client's control-plane calls. It used to write the key onto the
 * adapter instance. That instance is the caller's, and a caller who builds two
 * backends from one adapter got one key for both: the second backend's write
 * replaced nothing (the first had already set it) and adopted the first one's
 * key, so the credential that opens one backend opened the other.
 *
 * This answers `serviceKey` with the adapter's own key, read each time so that
 * one the adapter rotates is the one compared, or else with the backend's, and
 * leaves the instance untouched. Everything else is the instance's.
 *
 * A method's `this` depends on what the adapter is. An object literal — what
 * `createCustomAuthAdapter` returns, and every documented example — cannot hold
 * private fields, so its methods run with `this` as the view and read the key as
 * they read it from the instance before. A class instance may hold `#private`
 * fields, which only the instance itself can read, so its methods run with
 * `this` as the instance; a method of one that reads `this.serviceKey` sees the
 * value the caller configured on it.
 *
 * The view recognises the key itself, so an adapter that only verifies people
 * (a hosted identity provider's, say) serves the backend's own calls too, and
 * is not handed the key to look up.
 *
 * It is also where a reserved uid is turned away: every door that asks
 * the adapter who is calling (the data API, storage, MCP, the socket) asks this
 * view, so its `verifyRequest` and `verifyToken` answer only with users
 * {@link admittedAdapterUser} lets through.
 */
import type { AuthAdapter, AuthenticatedUser } from "@corabase/types";
import { extractBearerToken } from "./bearer-token";
import { safeCompare } from "./crypto-utils";
import { admittedAdapterUser, admittedTokenUser } from "./reserved-identity";
import { SERVICE_IDENTITY } from "./rls-scope";

/** @param backendKey The key of a backend whose adapter has none. */
export function withBackendServiceKey(adapter: AuthAdapter, backendKey: string): AuthAdapter {
    /** A key written onto the view, which is this backend's alone. */
    let written: { key: string | undefined } | undefined;
    // Only for an adapter that came without: a key its adapter has since
    // dropped is not to go on working as the backend's.
    const fallback = adapter.serviceKey ? undefined : backendKey;
    const currentKey = () => written ? written.key : adapter.serviceKey || fallback;
    const serviceKeyUser = (token: string | undefined): AuthenticatedUser | undefined => {
        const key = currentKey();
        return token && key && safeCompare(token, key)
            ? { uid: SERVICE_IDENTITY.uid, email: "service@corabase.internal", roles: [...SERVICE_IDENTITY.roles], isAdmin: true, rawToken: token }
            : undefined;
    };
    const prototype = Object.getPrototypeOf(adapter);
    const plainObject = prototype === Object.prototype || prototype === null;
    // Bound once per method, so reading one twice gives the same function — a
    // caller comparing or unsubscribing by identity keeps working.
    const bound = new Map<PropertyKey, { original: (...args: unknown[]) => unknown; bound: (...args: unknown[]) => unknown }>();

    const verifyRequest: AuthAdapter["verifyRequest"] = async request => {
        const token = extractBearerToken(request.headers.get("authorization"));
        return serviceKeyUser(token)
            ?? admittedAdapterUser(view, await adapter.verifyRequest.call(plainObject ? view : adapter, request), token);
    };
    const verifyToken: NonNullable<AuthAdapter["verifyToken"]> = async token => {
        const service = serviceKeyUser(token);
        if (service) return service;
        const self = plainObject ? view : adapter;
        // An adapter that verifies requests only is asked with one that carries
        // nothing but the token.
        const user = adapter.verifyToken
            ? await adapter.verifyToken.call(self, token)
            : await adapter.verifyRequest.call(self, new Request("http://localhost/", { headers: { Authorization: `Bearer ${token}` } }));
        return admittedTokenUser(view, user, token);
    };

    const view: AuthAdapter = new Proxy(adapter, {
        get(target, property, receiver) {
            if (property === "serviceKey") return currentKey();
            if (property === "verifyRequest") return verifyRequest;
            if (property === "verifyToken") return verifyToken;
            if (plainObject) return Reflect.get(target, property, receiver);
            const value: unknown = Reflect.get(target, property, target);
            if (typeof value !== "function") return value;
            const original = value as (...args: unknown[]) => unknown;
            const cached = bound.get(property);
            if (cached && cached.original === original) return cached.bound;
            const fresh = original.bind(target);
            bound.set(property, { original, bound: fresh });
            return fresh;
        },
        set(target, property, value, receiver) {
            // Still this backend's: a write here must not reach the instance
            // another backend reads.
            if (property === "serviceKey") {
                written = { key: typeof value === "string" ? value : undefined };
                return true;
            }
            return plainObject ? Reflect.set(target, property, value, receiver) : Reflect.set(target, property, value, target);
        },
        has(target, property) {
            return property === "serviceKey" || property === "verifyToken" || Reflect.has(target, property);
        }
    });
    return view;
}
