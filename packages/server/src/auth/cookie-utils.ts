import type { Context, MiddlewareHandler } from "hono";
import { hashString } from "@corabase/utils";
import { AUTH_FLOW_HEADER, type AuthResponsePayload } from "@corabase/types";
import { ApiError } from "../api/errors";
import type { HonoEnv } from "../api/types";
import type { CookieAuthConfig } from "./routes";
import { isMarkedRefreshToken, jwtOf, MAX_COOKIE_AGE_MS } from "./jwt";
import { identityHeader } from "./identity-headers";

/**
 * The refresh cookie's default name from before the rename to Corabase. A server
 * of an older release reads only this one, so it is written beside the
 * `__Host-` cookie (see {@link hostCookieName}): a rolling deploy or a rollback
 * would sign every browser out without it.
 */
export const DEFAULT_REFRESH_COOKIE_NAME = "__rb_refresh";

/** The refresh cookie only this host can set, by default. See {@link hostCookieName}. */
const HOST_REFRESH_COOKIE_NAME = "__Host-corabase_refresh";

/** Another name a refresh token is read under where no browser is asking. */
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
 * The name of the cookie a refresh token is trusted in, or undefined when the
 * deployment's settings rule it out.
 *
 * Any app on a host under the same domain can set a cookie on that domain, with
 * a longer path than ours so the browser sends it first, and a request does not
 * say who set what it carries. A browser takes a `__Host-` name only from the
 * host itself: `Secure`, `Path=/`, no `Domain`. So a configured `domain` or
 * `secure: false` keeps the plain cookie, and a configured `path`, which keeps
 * two backends on one host apart, is told apart in the name instead.
 */
function hostCookieName(config: CookieAuthConfig): string | undefined {
    const { name, path, domain, secure } = getCookieSettings(config);
    if (domain || secure === false || name.startsWith("__Host-")) return undefined;
    // The default's suffix, under `cora dev`, is the project's.
    const own = config.cookieName ? `__Host-${name}` : HOST_REFRESH_COOKIE_NAME + name.slice(DEFAULT_REFRESH_COOKIE_NAME.length);
    return `${own}${path === "/" ? "" : `_${hashString(path).toString(16)}`}`;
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
    //
    // Match the server's refresh token expiry rather than assuming it. This
    // was hardcoded to 30 days, which quietly capped every deployment's
    // sessions at 30 days no matter what JWT_REFRESH_EXPIRES_IN said: the row
    // in the database stayed valid for as long as it was configured to, and
    // the browser threw away the cookie that pointed at it. Re-set on every
    // rotation, so an active session's cookie slides forward with it.
    const maxAgeSeconds = Math.floor(Math.min(jwtOf(c).getRefreshTokenTtlMs(), MAX_COOKIE_AGE_MS) / 1000);
    const value = encodeURIComponent(refreshToken);
    const hostName = hostCookieName(config);
    writePlainCookie(c, config, value, maxAgeSeconds);
    if (hostName) {
        writeHostCookie(c, config, hostName, value, maxAgeSeconds);
        forgetQuestion(c, config, hostName, "", 0);
    }
}

/** Set the cookie under its configured name and attributes, or clear it with a `maxAgeSeconds` of 0. */
function writePlainCookie(c: Context<HonoEnv>, config: CookieAuthConfig, value: string, maxAgeSeconds: number): void {
    const settings = getCookieSettings(config);
    let cookie = `${settings.name}=${value}; Path=${settings.path}; HttpOnly; SameSite=${settings.sameSite}`;
    if (settings.secure ?? true) cookie += "; Secure";
    if (settings.domain) cookie += `; Domain=${settings.domain}`;
    c.header("Set-Cookie", `${cookie}; Max-Age=${maxAgeSeconds}`, { append: true });
}

function writeHostCookie(c: Context<HonoEnv>, config: CookieAuthConfig, name: string, value: string, maxAgeSeconds: number): void {
    const { sameSite } = getCookieSettings(config);
    c.header("Set-Cookie", `${name}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Secure; Max-Age=${maxAgeSeconds}`, { append: true });
}

/**
 * Clear the refresh token cookie.
 */
export function clearRefreshCookie(c: Context<HonoEnv>, cookieAuth: CookieAuthConfig | undefined): void {
    const config = cookieConfigFor(c, cookieAuth);
    if (!config) return;

    const hostName = hostCookieName(config);
    writePlainCookie(c, config, "", 0);
    if (hostName) {
        writeHostCookie(c, config, hostName, "", 0);
        forgetQuestion(c, config, hostName);
    }
}

/** The cookie that holds the note of {@link askWhoSetIt}. */
const trialCookieName = (hostName: string) => `${hostName}_trial`;

/**
 * Clear that note with the cookie it was about, and not before: a refresh that
 * fails on the way leaves the browser with both, to answer again.
 *
 * Where no cookie of ours is left, an empty note stays as long as a
 * full one: another tab may be on its way back, a laptop closed in between, and
 * is told by it from a proxy, which has none.
 */
function forgetQuestion(c: Context<HonoEnv>, config: CookieAuthConfig, hostName: string, note = "-", seconds = TRIAL_SECONDS): void {
    const name = trialCookieName(hostName);
    if (cookieValues(c, name).length > 0) writeHostCookie(c, config, name, note, seconds);
}

/**
 * The plain cookie names a refresh token is read under: the configured name alone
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
    return readRefreshTokens(c, body, cookieAuth)[0];
}

/** Every refresh token the request presents, the most trusted first. For a sign-out, which ends them all. */
export function readRefreshTokens(c: Context<HonoEnv>, body: { refreshToken?: string }, cookieAuth: CookieAuthConfig | undefined): string[] {
    const config = cookieConfigFor(c, cookieAuth);
    const tokens: string[] = [];
    if (config) {
        let noted: string[] = [];
        const hostName = hostCookieName(config);
        const add = (name: string) => tokens.push(...cookieValues(c, name).map(value => decodeCookieValue(value) ?? ""));
        if (hostName) {
            add(hostName);
            // Asked whose it was, the browser may hold its own only in the note.
            const trial = cookieValues(c, trialCookieName(hostName))[0]?.split("!");
            const plain = cookieValues(c, getCookieSettings(config).name);
            if (trial && plain.includes(trial[0])) {
                tokens.push(whichWasOurs(trial, plain) ?? "");
                noted = trial.slice(1);
            }
        }
        refreshCookieNamesRead(config).forEach(add);
        // A cookie a sibling host set for `/refresh` alone is not sent here, and
        // then two of the note may be ours: a sign-out ends both.
        tokens.push(...noted.map(value => decodeCookieValue(value) ?? ""));
    }
    const fromCookies = tokens.some(Boolean);
    if (!fromCookies && body.refreshToken && !(config && couldBeForged(c))) tokens.push(body.refreshToken);
    return [...new Set(tokens.filter(Boolean))].slice(0, MAX_LOOKUPS);
}

/**
 * The values the request carries under a cookie name, as they were sent.
 *
 * Only a space or a tab is taken off the name, which no browser keeps there. `trim()`
 * also takes off a no-break space, and a browser does let any host set a cookie
 * named that and then `__Host-…`.
 */
function cookieValues(c: Context<HonoEnv>, name: string): string[] {
    const prefix = `${name}=`;
    return (c.req.header("cookie") || "").split(";").map(part => part.replace(/^[ \t]+/, "").trimEnd())
        .filter(part => part.startsWith(prefix)).map(part => part.slice(prefix.length));
}

/** What a refresh needs to know of a token's row: its session, when it was issued, and whether it still opens it. */
export interface PresentedToken { sessionId?: string; issuedAt: Date; usable: boolean }

/**
 * How long a browser has to come back from {@link askWhoSetIt}. At once, as a
 * rule; a laptop closed in that moment comes back the next morning.
 */
const TRIAL_SECONDS = 24 * 60 * 60;

/** On the address a browser is sent back to, so that it is not asked without end. */
const TRIAL_PARAM = "cookie";

/** More plain cookies than any browser of ours holds, each of which costs a lookup. */
const MAX_LOOKUPS = 5;

/**
 * The refresh token a refresh goes by: the `__Host-` cookie's, or, where that
 * one opens nothing any more or an older server has since written over the plain
 * one beside it, the plain cookie's once it is known to be ours.
 *
 * The plain cookie is ours when it carries on the session the `__Host-` cookie
 * names, as an older server beside this one leaves it. Otherwise the browser is
 * asked (`redirect`, see {@link askWhoSetIt}), and only about a token of an
 * older server: a token of this one comes with a `__Host-` cookie, so by itself
 * it was put there by somebody else.
 *
 * Only a browser is asked: a program has no sibling hosts writing to its jar.
 * Nor is a page on `http://localhost`, whose browser may keep no `__Host-`
 * cookie. Any other page is, on http too: a sibling host may serve one, and
 * have it post a form here.
 *
 * REMOVE IN 2.0. The asking is for tokens of 0.43 alone, and the last of those
 * runs out `JWT_REFRESH_EXPIRES_IN` (30 days) after a deployment has upgraded.
 * Then the `__Host-` cookie answers by itself, and these go, a third of this
 * file: `askWhoSetIt`, `whichWasOurs`, `forgetQuestion`, `noted`, the `look` of
 * this function, the 307 of `/refresh`, `isMarkedRefreshToken`, and the plain
 * cookie written beside the `__Host-` one, except for `http://localhost`.
 * It costs: whoever goes from 0.43 straight to 2.0 signs in once more, and a
 * rollback to 0.43 signs everybody out. `refresh-cookie-model.test.ts` has to
 * pass without its scenes of 0.43.
 */
export async function presentedRefreshToken(
    c: Context<HonoEnv>,
    body: { refreshToken?: string },
    cookieAuth: CookieAuthConfig | undefined,
    look: (token: string) => Promise<PresentedToken | null>
): Promise<{ token?: string; redirect?: string }> {
    const config = cookieConfigFor(c, cookieAuth);
    const hostName = config && hostCookieName(config);
    if (!config || !hostName) return { token: readRefreshToken(c, body, cookieAuth) };

    const own = cookieValues(c, hostName)[0] ?? "";
    const trusted = decodeCookieValue(own) || undefined;
    const plain = [...new Set(cookieValues(c, getCookieSettings(config).name))];
    const origin = c.req.header("origin");
    const asked = origin !== undefined && !isLocalHttp(origin);

    const trialName = trialCookieName(hostName);
    const trial = cookieValues(c, trialName)[0]?.split("!");
    // Without the value written to ask, an older server has answered in our
    // place since, or a sign-in there: what the trial noted is out of date. An
    // empty note asks nothing, whoever has set a cookie to the same.
    const answered = trial !== undefined && trial.length > 1 && plain.includes(trial[0]);

    const trustedRow = trusted ? await look(trusted) : null;
    // The two are written together. What an older server has written over the
    // plain one since is newer than they are. A browser may also drop just that
    // one, from a jar a sibling host has filled, for a token kept from before.
    const replacesTrusted = (row: PresentedToken | null) => row?.usable === true && (!trustedRow || row.issuedAt >= trustedRow.issuedAt);
    if (trusted && trustedRow?.usable && (plain.length === 0 || plain.includes(own))) return { token: trusted };
    let another = false;
    if (trusted) {
        for (const value of plain.slice(0, MAX_LOOKUPS)) {
            const token = decodeCookieValue(value);
            const row = token ? await look(token) : null;
            const carriesOn = trustedRow?.sessionId !== undefined && row?.sessionId === trustedRow.sessionId;
            if (row?.usable && (carriesOn || (!asked && replacesTrusted(row)))) return { token };
            another ||= replacesTrusted(row);
        }
        // Not while a question is out: ours may be in the note of it alone.
        if (trustedRow?.usable && !another && !answered) return { token: trusted };
    }
    if (!asked) return { token: readRefreshToken(c, body, cookieAuth) };

    const otherwise = { token: trusted ?? (couldBeForged(c) ? undefined : body.refreshToken || undefined) };
    // Beside a newer one that may be ours, a form gets neither: the answer
    // would be written over the sign-in an older server has made.
    if (couldBeForged(c)) return another ? {} : otherwise;

    if (trial && answered) {
        const ours = whichWasOurs(trial, plain);
        if (ours && (!trustedRow || replacesTrusted(await look(ours)))) return { token: ours };
        forgetQuestion(c, config, hostName);
        writePlainCookie(c, config, "", 0);
        return otherwise;
    }
    // Not one in the spelling a question leaves behind: with the note of it
    // gone, nobody knows any more whose that was.
    const older = plain.filter(value => /^[0-9a-f]{80}$/.test(value) && !isMarkedRefreshToken(value));
    if (older.length === 0) return otherwise;
    const back = c.req.query(TRIAL_PARAM);
    // Back with neither cookie of the question: it was a proxy that followed
    // the redirect, with the browser's first headers. A browser keeps both.
    if (back !== undefined && !trial && plain.length === 1) return { token: plain[0] };
    // Back with the note alone: an older server has renewed the session for
    // another tab in between. Worth asking once more, about that one.
    if (back !== undefined && !(trial && back === "set")) return otherwise;
    // Not about tokens that open nothing: a request that hung while an older
    // server renewed the session would have its cookie written over the new one.
    const rows = await Promise.all(older.slice(0, MAX_LOOKUPS).map(look));
    if (!rows.some(row => row?.usable)) return otherwise;
    askWhoSetIt(c, config, trialName, older);
    return { redirect: `?${TRIAL_PARAM}=${back === undefined ? "set" : "again"}` };
}

/** Whether a page of this origin is served over plain http by the visitor's own machine. */
function isLocalHttp(origin: string): boolean {
    if (!URL.canParse(origin)) return false;
    const { protocol, hostname } = new URL(origin);
    return protocol === "http:" && (/^(.+\.)?localhost$/.test(hostname) || /^127(\.\d+){3}$/.test(hostname) || hostname === "[::1]");
}

/**
 * Overwrite our plain cookie, and note what the browser sent before.
 *
 * What a sibling host set is on the domain, and a cookie of ours is on this
 * host alone, so the write replaces ours and leaves theirs: of the values noted,
 * the one missing from the next request was ours. The new value is the same
 * token spelled differently, which a server of an older release still reads.
 */
function askWhoSetIt(c: Context<HonoEnv>, config: CookieAuthConfig, trialName: string, sent: string[]): void {
    const token = sent[sent.length - 1];
    const respelled = `%${token.charCodeAt(0).toString(16)}${token.slice(1)}`;
    writeHostCookie(c, config, trialName, [respelled, ...sent].join("!"), TRIAL_SECONDS);
    writePlainCookie(c, config, respelled, Math.floor(Math.min(jwtOf(c).getRefreshTokenTtlMs(), MAX_COOKIE_AGE_MS) / 1000));
}

/** The token {@link askWhoSetIt} replaced, when the browser's answer singles one out. */
function whichWasOurs([, ...sentBefore]: string[], sentNow: string[]): string | undefined {
    const replaced = sentBefore.filter(value => !sentNow.includes(value));
    return replaced.length === 1 ? decodeCookieValue(replaced[0]) : undefined;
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
