import type { Context, MiddlewareHandler } from "hono";
import { hashString } from "@corabase/utils";
import { AUTH_FLOW_HEADER, type AuthResponsePayload } from "@corabase/types";
import { ApiError } from "../api/errors";
import type { HonoEnv } from "../api/types";
import type { CookieAuthConfig } from "./routes";
import { jwtOf, MAX_COOKIE_AGE_MS } from "./jwt";
import { identityHeader } from "./identity-headers";

/**
 * The refresh cookie's default name, which this release still writes. Its name
 * from before the rename to Corabase: a server of an older release reads only
 * this one, so writing another during a rolling deploy or after a rollback
 * would sign every browser out.
 */
export const DEFAULT_REFRESH_COOKIE_NAME = "__rb_refresh";

/**
 * The name the refresh cookie moves to. Read beside
 * {@link DEFAULT_REFRESH_COOKIE_NAME} from this release on; the next release
 * writes it and clears the old one, still reading both.
 */
export const NEXT_REFRESH_COOKIE_NAME = "__corabase_refresh";

/**
 * The cookie's name when the app sets none.
 *
 * Under `cora dev` it carries the project's path, hashed. A browser keeps one
 * cookie jar for every port of `localhost`, so with one name for all, signing
 * in to a second project replaced the first one's refresh token, and its next
 * reload showed the sign-in screen.
 */
function defaultCookieName(): string {
    const devProject = process.env.CORABASE_DEV_PROJECT_ROOT;
    if (!devProject || process.env.NODE_ENV === "production") return DEFAULT_REFRESH_COOKIE_NAME;
    return `${DEFAULT_REFRESH_COOKIE_NAME}_${hashString(devProject).toString(16).padStart(8, "0")}`;
}

/**
 * Cookie auth helpers for httpOnly refresh tokens.
 */
export function getCookieSettings(config: CookieAuthConfig | undefined) {
    const COOKIE_NAME = config?.cookieName || defaultCookieName();
    const COOKIE_PATH = config?.path || "/";
    const COOKIE_SAMESITE = config?.sameSite || "Lax";
    const COOKIE_DOMAIN = config?.domain;
    const COOKIE_SECURE = config?.secure;

    return {
        name: COOKIE_NAME,
        path: COOKIE_PATH,
        sameSite: COOKIE_SAMESITE,
        domain: COOKIE_DOMAIN,
        secure: COOKIE_SECURE
    };
}

/**
 * Whether the request asks for the refresh token in the body
 * (`x-corabase-auth-flow: json`, or the old `x-rebase-auth-flow`): a client with no cookie jar, or one keeping a
 * sign-in apart from the page's cookie session.
 */
export function requestsJsonFlow(c: Context<HonoEnv>): boolean {
    return identityHeader(name => c.req.header(name), AUTH_FLOW_HEADER)?.trim().toLowerCase() === "json";
}

/**
 * The cookie settings that apply to this request: the server's, or none when
 * the request asks for the json flow.
 *
 * A json-flow request is answered exactly as a server without `cookieAuth`
 * answers it. The refresh token is read from the request body and returned in
 * the response body; the cookie is never read, set or cleared. That is what
 * keeps the exemption safe:
 *
 * - The cookie is the only credential a browser attaches by itself, and a
 *   json-flow request never reads it. Nothing it does can be forged across
 *   sites, and a cookie the page's script cannot read is never rotated into a
 *   token handed back in a body it can. The cookie path is unchanged.
 * - Every other credential a token-issuing route takes is in the request
 *   itself — a password, a code, the token in the body, a bearer access
 *   token — so whoever sends it already holds what the body token gives. A
 *   bearer access token already reaches a durable sign-in on its own: it can
 *   link a provider identity its holder controls.
 * - The header is not a CORS-safelisted one, so a cross-site page cannot
 *   send it without a preflight the server's CORS policy answers.
 */
function cookieConfigFor(c: Context<HonoEnv>, config: CookieAuthConfig | undefined): CookieAuthConfig | undefined {
    return config && !requestsJsonFlow(c) ? config : undefined;
}

/** The content types a browser sends to another origin without asking it first. */
const UNASKED_CONTENT_TYPES = new Set(["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]);

/**
 * Whether a page of another origin could have made the visitor's browser send
 * this request without the server's CORS policy having a say.
 *
 * Told from what a page cannot write: `Sec-Fetch-Site`, or `Origin` in a
 * browser without it. A request with neither is from no browser.
 */
export function couldBeForged(c: Context<HonoEnv>): boolean {
    if (c.req.header("authorization")) return false;
    const type = c.req.header("content-type")?.split(";")[0].trim().toLowerCase();
    if (type && !UNASKED_CONTENT_TYPES.has(type)) return false;

    const site = c.req.header("sec-fetch-site");
    if (site) return site !== "same-origin" && site !== "none";
    const origin = c.req.header("origin");
    if (!origin) return false;
    return !URL.canParse(origin) || new URL(origin).host !== c.req.header("host");
}

/**
 * Refuse a forged sign-in where a sign-in leaves a cookie behind: with the
 * credentials of the forger's own account, it would sign the visitor in to it.
 *
 * Not `/refresh` and `/logout`, which a frontend on another origin may call
 * with no body, and so with no content type. The first takes no token from the
 * body of such a request (see {@link readRefreshToken}).
 */
export function refuseForgedSignIn(cookieAuth: CookieAuthConfig | undefined): MiddlewareHandler<HonoEnv> {
    return async (c, next) => {
        const signsNobodyIn = c.req.method !== "POST" || /\/(refresh|logout)$/.test(c.req.path);
        if (!signsNobodyIn && cookieConfigFor(c, cookieAuth) && couldBeForged(c)) {
            throw ApiError.forbidden(
                "This request was refused: it came from another origin without saying it is JSON. " +
                "Send `Content-Type: application/json`.",
                "CSRF_REFUSED"
            );
        }
        await next();
    };
}

/**
 * Set the refresh token as an httpOnly cookie on the response.
 */
export function setRefreshCookie(c: Context<HonoEnv>, refreshToken: string, cookieAuth: CookieAuthConfig | undefined): void {
    const config = cookieConfigFor(c, cookieAuth);
    if (!config) return;

    const settings = getCookieSettings(config);
    // Secure unless the deployment explicitly says otherwise.
    //
    // This used to be inferred from `c.req.url`, which `@hono/node-server`
    // derives from `socket.encrypted` — so behind any TLS-terminating proxy,
    // which is the normal production topology, the server saw `http` and
    // omitted the flag. The refresh token is a credential with a lifetime
    // measured in months, and it was travelling in cleartext on every request
    // to a plain-http URL on the same host.
    //
    // Inverted rather than patched: no request header can downgrade this, since
    // `X-Forwarded-Proto` is written by whoever is talking to us. Only
    // `cookieAuth.secure: false` turns it off, which is a deployment saying so
    // deliberately. Local development does not need that escape hatch —
    // browsers treat `http://localhost` as a trustworthy origin and accept
    // Secure cookies there.
    const isSecure = settings.secure ?? true;

    let cookie = `${settings.name}=${encodeURIComponent(refreshToken)}; Path=${settings.path}; HttpOnly; SameSite=${settings.sameSite}`;
    if (isSecure) cookie += "; Secure";
    if (settings.domain) cookie += `; Domain=${settings.domain}`;
    // Match the server's refresh token expiry rather than assuming it. This
    // was hardcoded to 30 days, which quietly capped every deployment's
    // sessions at 30 days no matter what JWT_REFRESH_EXPIRES_IN said: the row
    // in the database stayed valid for as long as it was configured to, and
    // the browser threw away the cookie that pointed at it. Re-set on every
    // rotation, so an active session's cookie slides forward with it.
    const maxAgeSeconds = Math.floor(Math.min(jwtOf(c).getRefreshTokenTtlMs(), MAX_COOKIE_AGE_MS) / 1000);
    cookie += `; Max-Age=${maxAgeSeconds}`;
    c.header("Set-Cookie", cookie, { append: true });
}

/**
 * Clear the refresh token cookie.
 */
export function clearRefreshCookie(c: Context<HonoEnv>, cookieAuth: CookieAuthConfig | undefined): void {
    const config = cookieConfigFor(c, cookieAuth);
    if (!config) return;

    const settings = getCookieSettings(config);
    let cookie = `${settings.name}=; Path=${settings.path}; HttpOnly; SameSite=${settings.sameSite}; Max-Age=0`;
    // Mirror the attributes the cookie was set with, so the clear matches it.
    if (settings.secure ?? true) cookie += "; Secure";
    if (settings.domain) cookie += `; Domain=${settings.domain}`;
    c.header("Set-Cookie", cookie, { append: true });
}

/**
 * The cookie names a refresh token is read under: the configured name alone
 * when a project set `cookieName`, else the name written now and the one it
 * moves to.
 */
export function refreshCookieNamesRead(config: CookieAuthConfig | undefined): string[] {
    if (config?.cookieName) return [config.cookieName];
    const own = defaultCookieName();
    // Under `cora dev` only the project's own: the shared names may hold the
    // session of another project on this `localhost`.
    return own === DEFAULT_REFRESH_COOKIE_NAME ? [own, NEXT_REFRESH_COOKIE_NAME] : [own];
}

/**
 * Read the refresh token from the request — cookie first, then body fallback.
 * A json-flow request is read from the body alone (see `cookieConfigFor`), and
 * a request another origin could have forged from the cookie alone.
 *
 * An empty string is no token, wherever it comes from. In cookie mode every
 * response this server sends carries `refreshToken: ""` (see
 * `redactRefreshToken`), and a client that echoes it back — `@corabase/client`
 * did, on every refresh from a live tab — is presenting nothing. Taking the
 * body's `""` as the token, or refusing it at the schema, kept the cookie
 * beside it from ever being read.
 */
export function readRefreshToken(c: Context<HonoEnv>, body: { refreshToken?: string }, cookieAuth: CookieAuthConfig | undefined): string | undefined {
    const config = cookieConfigFor(c, cookieAuth);
    if (config) {
        const cookies = (c.req.header("cookie") || "").split(";").map(part => part.trim());
        for (const name of refreshCookieNamesRead(config)) {
            const prefix = `${name}=`;
            for (const part of cookies) {
                if (part.startsWith(prefix)) {
                    const fromCookie = decodeCookieValue(part.slice(prefix.length));
                    if (fromCookie) return fromCookie;
                }
            }
        }
    }
    if (config && couldBeForged(c)) return undefined;
    return body.refreshToken || undefined;
}

/**
 * A cookie value as this server wrote it, or `undefined` when it is not valid
 * percent-encoding.
 *
 * `setRefreshCookie` encodes, so such a value is never one of ours: it is a
 * cookie of the same name set by somebody else — a sibling subdomain can set
 * one on the parent domain. It is no token, and the next cookie of the name
 * may be. A throw here would answer 500 on `/refresh` and on `/logout`, and
 * `/logout` would never reach the line that clears the cookie.
 */
function decodeCookieValue(value: string): string | undefined {
    try {
        return decodeURIComponent(value);
    } catch {
        return undefined;
    }
}

/**
 * Redact the refresh token from the response body when cookie mode is active
 * for this request (not for a json-flow one: see `cookieConfigFor`).
 */
export function redactRefreshToken(
    response: AuthResponsePayload,
    c: Context<HonoEnv>,
    refreshToken: string,
    cookieAuth: CookieAuthConfig | undefined
): AuthResponsePayload {
    const config = cookieConfigFor(c, cookieAuth);
    if (!config) return response;

    setRefreshCookie(c, refreshToken, config);
    return {
        ...response,
        tokens: {
            ...response.tokens,
            refreshToken: "" // Omit from JSON body — the cookie carries it
        }
    };
}
