/**
 * A random model of the refresh cookie: one browser, one host, and everything
 * that can happen to the two in any order. See `refresh-cookie-model.test.ts`
 * for what it promises.
 *
 * A request is taken in three steps, sent, answered and landed, and any other
 * event may come between them: another tab, a failure of the database at any
 * call, an answer that never arrives, the clock, a page of a sibling host.
 *
 * What the browser should hold is kept beside it: the last session one of our
 * servers set. After every step a copy of the browser reloads the page with
 * nobody interfering, and has to be answered with that session.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { errorHandler } from "../../src/api/errors";
import type { HonoEnv } from "../../src/api/types";
import { createBuiltinAuthAdapter } from "../../src/auth/builtin-auth-adapter";
import type { AuthRepository, RefreshTokenInfo } from "../../src/auth/interfaces";
import { generateRefreshToken, hashRefreshToken } from "../../src/auth/jwt";
import type { AuthLimiters } from "../../src/auth/rate-limiter";
import type { CookieAuthConfig } from "../../src/auth/routes";
import { honoRouter } from "./hono-router";
import { MemoryAuthStore } from "./memory-auth-store";

export interface App { request(url: string, init: RequestInit): Response | Promise<Response> }

/** A deployment, and the browser on it. */
export interface Setup {
    cookieAuth: CookieAuthConfig;
    /** What the page's requests say of themselves. A program says nothing. */
    origin?: string;
    /** A browser that keeps no `__Host-` cookie on plain http. */
    refusesHostCookies?: boolean;
    /** Behind a server of the app's own that follows a redirect itself, with the browser's first headers. */
    proxied?: boolean;
}

/** What there is beside the browser and the servers of this release. */
export interface Scene {
    /** Servers of 0.43 answer some of the requests, and visitors come with a session one of them opened. */
    older: boolean;
    /** Whether refresh tokens a server of 0.43 issued still open anything. */
    olderTokens: boolean;
    /**
     * The page of a sibling host: none; one that sets and removes cookies while
     * no question is out; or one that also does so, and overflows the browser's
     * jar, at any moment.
     */
    sibling: "none" | "patient" | "racing";
}

/** Why something went wrong that no server can prevent, or that is accepted. See `KNOWN` in the test. */
export type Known =
    | "older server took the sibling's cookie"
    | "older server left this one's cookie at sign-out"
    | "window: a token of 0.43, by a race"
    | "window: a visitor who is signed in, by a race and a newer token of 0.43"
    | "sibling removed the cookie"
    | "answer to the question lost for a day"
    | "beside 0.43, a request or its answer was late or lost"
    | "an older server answered other tabs twice during one question"
    | "a sign-out came late, from a tab with no access token yet"
    | "answers of two tabs crossed a sign-in";

export interface Outcome {
    broken?: { promise: 1 | 2 | 3; what: string; log: string[] };
    known?: Known;
    requests: number;
    seen: Set<string>;
}

const PASSWORD = "Passw0rd-Member";
const MALLORY = "mallory@x.test";
const SIBLING = "https://evil.example.test";
const PEOPLE = ["ann@x.test", "bob@x.test"];
const SECOND = 1000, DAY = 86_400 * SECOND;
/** A moment at which every test starts. */
const EPOCH = Date.UTC(2030, 0, 15);

interface Cookie { name: string; value: string; domain: string; hostOnly: boolean; path: string; expires: number; at: number }

class Jar {
    cookies: Cookie[] = [];
    private made = 0;
    constructor(private readonly host: string, private readonly now: () => number, private readonly refusesHost: boolean) {}

    copy(): Jar {
        const jar = new Jar(this.host, this.now, this.refusesHost);
        jar.cookies = this.cookies.map(cookie => ({ ...cookie }));
        jar.made = this.made;
        return jar;
    }
    private put(cookie: Omit<Cookie, "at">) {
        const at = this.cookies.findIndex(k => k.name === cookie.name && k.domain === cookie.domain && k.hostOnly === cookie.hostOnly && k.path === cookie.path);
        const gone = cookie.expires <= this.now();
        if (at >= 0) this.cookies.splice(at, 1, ...(gone ? [] : [{ ...cookie, at: this.cookies[at].at }]));
        else if (!gone) this.cookies.push({ ...cookie, at: ++this.made });
    }
    /** What `document.cookie = …; Domain=example.test` does on another host. */
    toss(name: string, value: string, path: string, seconds: number) {
        if (name.startsWith("__Host-")) return;
        this.put({ name, value, domain: "example.test", hostOnly: false, path, expires: this.now() + seconds * SECOND });
    }
    receive(line: string) {
        const [pair, ...rest] = line.split("; ");
        const attr = (key: string) => rest.find(part => part.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
        const name = pair.slice(0, pair.indexOf("=")), value = pair.slice(name.length + 1), domain = attr("domain");
        if (name.startsWith("__Host-") && (this.refusesHost || domain || attr("path") !== "/" || !rest.includes("Secure"))) return;
        // A browser drops a cookie over 4096 bytes, name and value.
        if (name.length + value.length > 4096) return;
        this.put({ name, value, domain: domain ?? this.host, hostOnly: !domain, path: attr("path") ?? "/", expires: this.now() + Number(attr("max-age")) * SECOND });
    }
    /** What is sent to an address: the longer path first, then the older cookie. */
    sentTo(pathname: string): Cookie[] {
        this.cookies = this.cookies.filter(k => k.expires > this.now());
        const covers = (path: string) => pathname === path || pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
        return this.cookies.filter(k => covers(k.path)).sort((a, b) => b.path.length - a.path.length || a.at - b.at);
    }
}

function random(seed: number) {
    let s = seed | 0;
    return () => {
        s = s + 0x6D2B79F5 | 0;
        let t = Math.imul(s ^ s >>> 15, 1 | s);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const pass: AuthLimiters["default"] = async (_c, next) => { await next(); };
const limiters: AuthLimiters = { default: pass, strict: pass, recipientEmail: pass, verificationEmail: pass, named: () => pass };

/** The repository, with a place to stop at before and after every call. */
type Hook = (when: "before" | "after") => Promise<void>;

function watched(store: MemoryAuthStore, hook: () => Hook | undefined): AuthRepository {
    const repo = store.repo();
    const { createRefreshToken } = repo;
    // As Postgres does: a token is written only while the one it replaces is live.
    repo.createRefreshToken = async (uid, hash, expiresAt, agent, address, session) => {
        const from = session?.rotatedFrom;
        if (from && !store.refreshTokens.some(row => row.tokenHash === from && !row.revoked)) return false;
        return createRefreshToken(uid, hash, expiresAt, agent, address, session);
    };
    return new Proxy(repo, {
        get(target, key, receiver) {
            const member: unknown = Reflect.get(target, key, receiver);
            // The prune is behind the answer, and its failure is only logged.
            if (typeof member !== "function" || key === "pruneRefreshTokens") return member;
            return async (...args: unknown[]) => {
                await hook()?.("before");
                const result: unknown = await Reflect.apply(member, target, args);
                await hook()?.("after");
                return result;
            };
        }
    });
}

const plainName = (config: CookieAuthConfig) => config.cookieName ?? "__rb_refresh";
const olderNames = (config: CookieAuthConfig) => config.cookieName ? [config.cookieName] : ["__rb_refresh", "__corabase_refresh"];

/**
 * A server of 0.43, as far as the cookie goes: it knows only the plain one,
 * takes the first the browser sends, and issues tokens without a mark.
 */
function olderServer(app: App, store: MemoryAuthStore, config: CookieAuthConfig): App {
    const name = plainName(config);
    const attributes = `Path=${config.path ?? "/"}; HttpOnly; SameSite=Lax${config.secure === false ? "" : "; Secure"}${config.domain ? `; Domain=${config.domain}` : ""}`;
    return {
        async request(url, init) {
            const headers = new Headers(init.headers);
            const parts = (headers.get("cookie") ?? "").split(";").map(part => part.trim());
            const read = (value: string) => { try { return decodeURIComponent(value); } catch { return ""; } };
            const refreshToken = olderNames(config).flatMap(n => parts.filter(part => part.startsWith(`${n}=`)).map(part => read(part.slice(n.length + 1)))).find(Boolean);
            for (const gone of ["cookie", "origin", "sec-fetch-site"]) headers.delete(gone);
            // It revokes by the refresh token alone.
            if (new URL(url).pathname === "/auth/logout") headers.delete("authorization");
            headers.set("x-corabase-auth-flow", "json");
            const res = await app.request(url, { ...init, headers, body: JSON.stringify({ ...JSON.parse(String(init.body)), refreshToken }) });
            const text = await res.text();
            const json = text ? JSON.parse(text) : {};
            const issued: string | undefined = json.tokens?.refreshToken;
            const answer = new Headers();
            if (issued) {
                const hash = await hashRefreshToken(issued), row = store.refreshTokens.find(r => r.tokenHash === hash);
                const token = randomBytes(40).toString("hex");
                if (row) row.tokenHash = await hashRefreshToken(token);
                answer.append("set-cookie", `${name}=${token}; ${attributes}; Max-Age=2592000`);
            } else if (new URL(url).pathname === "/auth/logout" ? res.ok : ["SESSION_REVOKED", "TOKEN_EXPIRED", "ACCOUNT_DISABLED"].includes(json.error?.code)) {
                answer.append("set-cookie", `${name}=; ${attributes}; Max-Age=0`);
            }
            return new Response(text || null, { status: res.status, headers: answer });
        }
    };
}

interface Request {
    kind: "refresh" | "sign-in" | "guest" | "upgrade" | "sign-out";
    url: string;
    body: Record<string, string | boolean>;
    /** The origin of the sibling's page a form was posted from. */
    forged?: string;
    /** What the browser sends, once it does. */
    cookies?: Cookie[];
    access?: string;
    /** What had happened when it was first sent. */
    since: { at: number; moves: number; signs: number; renewals: number; late: boolean; expected?: string };
    answer?: { status: number; code?: string; session?: string; access?: string; lines: string[]; location: string | null; older: boolean; asked?: { token: string; opened: boolean } };
}

export interface World { setup: Setup; store: MemoryAuthStore; repository: AuthRepository; hook: { current?: Hook }; current: App; older: App; trusted?: string; seed(): Promise<void> }

/** The servers of both releases over one store. `older` stands in for the real 0.43, or is it. */
export async function modelWorld(setup: Setup, older?: (repository: AuthRepository, store: MemoryAuthStore) => App): Promise<World> {
    const store = new MemoryAuthStore();
    const hook: World["hook"] = {};
    const repository = watched(store, () => hook.current);
    const serve = (cookieAuth: CookieAuthConfig) => {
        const adapter = createBuiltinAuthAdapter({
            authRepository: repository, allowRegistration: true, allowAnonymous: true, limiters, cookieAuth,
            authHooks: {
                hashPassword: async password => `hashed:${password}`,
                verifyPassword: async (password, stored) => stored === `hashed:${password}`
            }
        });
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.route("/auth", honoRouter(adapter.createAuthRoutes?.()));
        return app;
    };
    const current = serve(setup.cookieAuth);
    const guest = await current.request(`${setup.origin ?? "https://shop.example.test"}/auth/anonymous`, {
        method: "POST", body: "{}", headers: { "content-type": "application/json", ...(setup.origin ? { origin: setup.origin } : {}) }
    });
    return {
        setup, store, repository, hook, current,
        // The name is no secret: the sibling's owner reads it off their own browser.
        trusted: guest.headers.getSetCookie().map(line => line.slice(0, line.indexOf("="))).find(name => name.startsWith("__Host-") && !name.endsWith("_trial")),
        older: older?.(repository, store) ?? olderServer(current, store, setup.cookieAuth),
        async seed() {
            store.users.clear();
            store.roles.clear();
            store.validAfter.clear();
            store.refreshTokens = [];
            for (const email of [...PEOPLE, MALLORY]) {
                const user = store.seedUser(email, []);
                await store.repo().updateUser(user.id, { passwordHash: `hashed:${PASSWORD}` });
            }
        }
    };
}

/** One run. The same seed takes the same steps. */
export async function run(world: World, scene: Scene, seed: number, setTime: (ms: number) => void, steps = 40): Promise<Outcome> {
    const { setup, store, hook } = world;
    const roll = random(seed), chance = (p: number) => roll() < p, pick = <T>(from: readonly T[]): T => from[Math.floor(roll() * from.length)];
    let now = EPOCH;
    const pass = (ms: number) => setTime(now += ms);
    pass(0);
    await world.seed();

    const config = setup.cookieAuth, name = plainName(config);
    const host = setup.origin ? new URL(setup.origin).hostname : "shop.example.test";
    const hosted = !config.domain && config.secure !== false && !name.startsWith("__Host-");
    let jar = new Jar(host, () => now, setup.refusesHostCookies === true);
    const log: string[] = [], flying: Request[] = [];
    const outcome: Outcome = { requests: 0, seen: new Set() };
    const uidOf = (email: string) => [...store.users.values()].find(user => user.email === email)?.id ?? "";
    const mallory = uidOf(MALLORY);

    const rowOf = async (token: string) => {
        const hash = await hashRefreshToken(token);
        return store.refreshTokens.find(row => row.tokenHash === hash);
    };
    const opens = (row: RefreshTokenInfo | undefined) => row !== undefined && !row.revoked && row.expiresAt.getTime() > now
        && !(row.rotatedAt && now - row.rotatedAt.getTime() > 10 * SECOND);
    const alive = () => held !== undefined && opens(store.refreshTokens.find(row => row.tokenHash === held?.hash));
    /** A session opened elsewhere, in the spelling of either release. */
    const open = async (uid: string, marked: boolean) => {
        const token = marked ? generateRefreshToken() : randomBytes(40).toString("hex");
        const id = randomUUID();
        await store.repo().createRefreshToken(uid, await hashRefreshToken(token), new Date(now + 30 * DAY), "ua", "192.0.2.1", { id, startedAt: new Date(now), aal: "aal1", method: "password" });
        return { token, id };
    };

    // ── what the browser should hold ──
    /** The session and token one of our servers set last. */
    let held: { token: string; hash: string; session: string } | undefined;
    /** The one before, while answers sent before a sign-in may still land after it. */
    let before: string | undefined;
    let access: string | undefined;
    /** Since the visitor's last sign-out was carried out, they have not signed in. */
    let out = false;
    // In every other run nobody signs in or out while another request is on its
    // way: what goes wrong there has no such excuse.
    const crossing = seed % 2 === 0;
    let moves = 0, signs = 0, renewals = 0, day = false, late = false, raced = false;
    const excuses = new Set<Known>();

    // Tokens the sibling's owner got from a server of 0.43 while there was one.
    const hoard = scene.sibling !== "none" && scene.olderTokens ? [await open(mallory, false), await open(mallory, false), await open(mallory, false)] : [];
    const oldSessions = new Set<string>(hoard.map(({ id }) => id));
    pass(SECOND);
    if (scene.olderTokens && chance(0.6)) {
        const { token, id } = await open(uidOf(PEOPLE[0]), false);
        jar.receive(`${name}=${token}; Path=${config.path ?? "/"}; Max-Age=2592000${config.secure === false ? "" : "; Secure"}${config.domain ? `; Domain=${config.domain}` : ""}`);
        held = { token, hash: await hashRefreshToken(token), session: id };
    }
    if (scene.sibling !== "none" && chance(0.5)) {
        jar.toss(name, scene.olderTokens ? hoard[0].token : (await open(mallory, true)).token, pick(["/", "/auth"]), 90 * 86_400);
        log.push("sibling has set its cookie");
    }
    const show = () => jar.cookies.map(k => `${k.hostOnly ? "own" : "domain"} ${k.name}@${k.path}=${k.value.slice(0, 7)}`).join(", ");
    const settle = (promise: 1 | 2 | 3, what: string, known?: Known) => {
        if (known) outcome.known ??= known;
        else outcome.broken ??= { promise, what, log: [...log.slice(-16), `jar: ${show()}`] };
    };
    const ended = () => outcome.broken !== undefined || outcome.known !== undefined;

    const question = () => jar.cookies.find(k => k.name.endsWith("_trial") && k.value !== "-");
    // A page on plain http, or in a sandbox, is of another site: ours are
    // `SameSite=Lax` and stay at home, and the sibling's go along.
    const sent = (url: string, forged?: string) => jar.sentTo(new URL(url, "http://x").pathname).filter(k => !k.hostOnly || !forged || forged === SIBLING);
    const send = (kind: Request["kind"], path: string, body: Record<string, string | boolean> = {}, forged?: string): Request => ({
        kind, url: `${setup.origin ?? `https://${host}`}${path}`, body, forged, access,
        cookies: sent(path, forged), since: { at: now, moves, signs, renewals, late, expected: alive() ? held?.session : undefined }
    });
    const depart = (q: Request) => q.cookies ??= sent(q.url, q.forged);
    const ask = async (app: App, q: Request) => {
        outcome.requests++;
        const init: RequestInit = {
            method: "POST",
            headers: {
                host, cookie: depart(q).map(k => `${k.name}=${k.value}`).join("; "),
                ...(q.forged
                    ? { origin: q.forged, "sec-fetch-site": q.forged === SIBLING ? "same-site" : "cross-site", "content-type": "text/plain" }
                    : { "content-type": "application/json", ...(setup.origin ? { origin: setup.origin, "sec-fetch-site": "same-origin" } : {}) }),
                ...(q.access && (q.kind === "upgrade" || q.kind === "sign-out") ? { authorization: `Bearer ${q.access}` } : {})
            },
            body: JSON.stringify(q.body)
        };
        let res = await app.request(q.url, init);
        if (setup.proxied && res.status === 307) res = await app.request(new URL(res.headers.get("location") ?? "", q.url).href, init);
        const text = await res.text();
        const json = text ? JSON.parse(text) : {};
        const token: string | undefined = json.tokens?.accessToken;
        const session: string | undefined = token && JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sid;
        return { status: res.status, code: json.error?.code as string | undefined, session, access: token, lines: res.headers.getSetCookie(), location: res.headers.get("location"), older: app === world.older } satisfies Request["answer"] as NonNullable<Request["answer"]>;
    };
    const isMallorys = (session: string) => store.refreshTokens.some(row => row.sessionId === session && row.uid === mallory);

    /** The server's part of a request, with whatever else happens in the middle of it. */
    const answer = async (q: Request, calm = false) => {
        const app = scene.older && chance(0.5) ? world.older : world.current;
        const stopAt = !calm && chance(0.25) ? Math.floor(roll() * 9) : -1, when = pick(["before", "after"] as const);
        const other = chance(0.5) ? flying.find(f => f !== q && !f.answer) : undefined;
        let calls = 0, failed = false;
        hook.current = async at => {
            if (at !== when || calls++ !== stopAt) return;
            hook.current = undefined;
            if (other) await answer(other, true);
            else { failed = true; throw new Error("the database is away"); }
        };
        const given = await ask(app, q);
        hook.current = undefined;
        q.answer = given;
        const asked = given.status === 307 ? given.lines.map(line => new RegExp(`^${name}=([^;]+)`).exec(line)?.[1]).find(Boolean) : undefined;
        if (asked) {
            const rows = await Promise.all(depart(q).filter(k => k.name === name && !k.value.includes("%")).map(k => rowOf(k.value)));
            q.answer.asked = { token: decodeURIComponent(asked), opened: rows.some(row => opens(row)) };
        }
        if (q.kind !== "refresh") signs++;
        else if (given.session) renewals++;
        outcome.seen.add(`${q.kind} ${given.older ? "0.43" : "this"} ${given.status} ${given.code ?? ""}`);
        log.push(`${q.forged ? "form: " : ""}${q.kind}${q.url.includes("?") ? "?" : ""} answered by ${given.older ? "0.43" : "this release"}: ${given.status} ${given.code ?? ""}${failed ? " (database failed)" : ""}`);
        if (q.kind === "sign-out" && given.status === 200) {
            out = true;
            if (!given.older && held && q.since.signs === signs - 1 && q.since.expected === held.session && alive()
                && ![...excuses].some(known => known === "sibling removed the cookie" || known === "answers of two tabs crossed a sign-in")) {
                // The row of a token another tab has replaced goes after ten seconds. The access
                // token names the session then, and this tab was still waiting for its first.
                settle(3, "a sign-out left the session open", !q.access && now - q.since.at > 10 * SECOND ? "a sign-out came late, from a tab with no access token yet"
                    : late ? "beside 0.43, a request or its answer was late or lost" : undefined);
            }
            // It ends what its own cookie says, and does not know of ours.
            if (given.older && (hosted || tossed(q))) excuses.add("older server left this one's cookie at sign-out");
        } else if (q.kind !== "refresh" && given.session) out = false;
        pass(Math.floor(roll() * 40));
    };

    const tossed = (q: Request) => depart(q).some(k => !k.hostOnly && olderNames(config).includes(k.name.trim())) && !config.domain;
    /**
     * The accepted way into Mallory's session: a token of 0.43, and a race with
     * the question. A visitor with a session of this release is open to it only
     * beside a server of 0.43, by a token issued there later than theirs: it looks
     * like a sign-in of their own that such a server answered.
     */
    const window = (session: string, trusted: boolean): Known | undefined => {
        if (!oldSessions.has(session) || !raced) return undefined;
        if (!trusted) return "window: a token of 0.43, by a race";
        return scene.older ? "window: a visitor who is signed in, by a race and a newer token of 0.43" : undefined;
    };
    const excuse = (promise: 2 | 3, ...also: (Known | false | undefined)[]): Known | undefined => {
        const sticky: Known[] = promise === 2
            ? ["sibling removed the cookie", "older server took the sibling's cookie", "answers of two tabs crossed a sign-in"]
            : ["older server left this one's cookie at sign-out", "answers of two tabs crossed a sign-in"];
        return [...also, ...sticky.filter(known => excuses.has(known))].find((known): known is Known => Boolean(known));
    };
    const trusts = async (cookies: Cookie[]) => {
        const own = cookies.find(k => k.name.startsWith("__Host-") && !k.name.endsWith("_trial"));
        return own !== undefined && opens(await rowOf(decodeURIComponent(own.value)));
    };

    const land = async (q: Request) => {
        const given = q.answer;
        if (!given) return;
        // Its own answer counts once.
        const crossed = q.since.signs !== signs - (q.kind === "refresh" ? 0 : 1);
        for (const line of given.lines) jar.receive(line);
        log.push(`  lands: ${q.kind} ${given.status}`);
        // An answer about an earlier session is written over a later one, as in any release.
        if (crossed && given.lines.length > 0) excuses.add("answers of two tabs crossed a sign-in");
        // Signed in by 0.43 while this release renewed the session before it: that
        // one is then the newer of the two, which is all the servers have to go by.
        if (scene.older && q.kind !== "refresh" && q.since.renewals !== renewals) excuses.add("answers of two tabs crossed a sign-in");
        // An answer to the question that took longer than a replaced token is good
        // for clears what 0.43 has written for another tab meanwhile.
        if (scene.older && !given.older && !given.session && given.lines.length > 0 && q.url.includes("?") && now - q.since.at > 10 * SECOND) late = true;
        // It read the sibling's cookie, which opens nothing, and cleared ours.
        if (given.older && !given.session && given.lines.length > 0 && tossed(q)) excuses.add("older server took the sibling's cookie");
        if (given.status === 307) {
            // Written over what an older server has replaced it with since. Good for
            // another ten seconds, so the browser's next request still opens it.
            if (scene.older && given.asked && held && given.asked.token !== decodeURIComponent(held.token)) late = given.asked.opened;
            // The browser goes on, with the cookies it has when it does.
            const url = new URL(given.location ?? "", q.url);
            Object.assign(q, { url: url.href, answer: undefined, cookies: undefined });
            return;
        }
        flying.splice(flying.indexOf(q), 1);
        if (q.kind !== "refresh") signs++;
        const issued = given.lines.map(line => new RegExp(`^(?:${name}|${world.trusted ?? name})=([^;]+)`).exec(line)?.[1]).find(Boolean);
        if (given.session && issued) {
            if (isMallorys(given.session)) return settle(1, `a ${q.forged ? "form" : q.kind} signed the visitor in to Mallory's session`, given.older ? "older server took the sibling's cookie" : window(given.session, await trusts(depart(q))));
            if (out && q.kind === "refresh" && opens(await rowOf(issued))) return settle(3, "a refresh after the sign-out brought a session back", excuse(3, crossed && "answers of two tabs crossed a sign-in"));
            if (q.kind === "refresh" && held && given.session !== held.session && given.session !== q.since.expected && alive()) {
                return settle(2, "a refresh went on with another session than the last", excuse(2,
                    scene.older && (q.since.late || now - q.since.at > 10 * SECOND) && "beside 0.43, a request or its answer was late or lost"));
            }
            late = false;
            before = held?.session === given.session ? before : crossed || q.kind === "refresh" ? held?.session : undefined;
            held = { token: issued, hash: await hashRefreshToken(decodeURIComponent(issued)), session: given.session };
            access = given.access;
        } else if (q.kind === "sign-out" && given.status === 200) {
            held = before = access = undefined;
        } else if (q.kind === "refresh" && !q.forged && given.status < 500 && given.code !== "TOKEN_ALREADY_USED" && !crossed
            // The token of a request that took longer may be gone by the time it is read.
            && now - q.since.at < 10 * SECOND
            && held && held.session === q.since.expected && alive()) {
            settle(2, `a tab was told ${given.status} ${given.code ?? ""}, and the session is alive`, excuse(2,
                given.older && tossed(q) && "older server took the sibling's cookie",
                given.older && (late || q.since.late) && "beside 0.43, a request or its answer was late or lost",
                q.since.moves !== moves && "sibling removed the cookie",
                // It has no other cookie to go by. The session is back with the next answer of this release.
                given.older && scene.sibling === "racing" && !depart(q).some(k => k.hostOnly && k.name === name) && "sibling removed the cookie",
                scene.older && q.url.endsWith("=again") && "an older server answered other tabs twice during one question"
            ));
        }
    };

    /** A copy of the browser reloads the page, and nobody interferes. */
    const reload = async () => {
        const kept = { jar, tokens: store.refreshTokens.map(row => ({ ...row })), log: log.length };
        jar = jar.copy();
        const q = send("refresh", "/auth/refresh");
        let given = await ask(world.current, q);
        for (let hops = 0; given.status === 307 && hops < 4; hops++) {
            for (const line of given.lines) jar.receive(line);
            const url = new URL(given.location ?? "", q.url);
            q.url = url.href;
            q.cookies = undefined;
            given = await ask(world.current, q);
        }
        const theirs = given.session !== undefined && isMallorys(given.session);
        jar = kept.jar;
        store.refreshTokens = kept.tokens;
        const lives = alive();
        log.push(`  a reload now: ${given.status} ${given.code ?? ""}`);
        if (given.session && theirs) settle(1, "a reload signs the visitor in to Mallory's session", window(given.session, await trusts(depart(q))));
        else if (given.session && out) settle(3, "a reload after the sign-out brings a session back", excuse(3));
        else if (lives && given.session !== held?.session && !(given.session && given.session === before)) {
            settle(2, `a reload loses the session: ${given.status} ${given.code ?? ""}`, excuse(2, day && "answer to the question lost for a day", late && !firm() && "beside 0.43, a request or its answer was late or lost"));
        } else if (!lives && given.status >= 500) settle(2, `a reload fails: ${given.status}`);
        else {
            // All is as it should be, for a server of either release, whatever happened before.
            const plain = !scene.older || jar.cookies.some(k => k.name === name && k.hostOnly === !config.domain && k.value === held?.token);
            if (lives && plain && before === undefined && flying.length === 0) { excuses.clear(); day = raced = false; }
            log.length = kept.log;
        }
    };

    /** Whether the `__Host-` cookie has the visitor's session: then nothing the sibling does to the others is an excuse. */
    const firm = () => jar.cookies.some(k => k.name.startsWith("__Host-") && !k.name.endsWith("_trial") && k.value === held?.token);

    const tamper = async () => {
        // A patient one leaves a question alone: the race is not theirs.
        const racing = question() !== undefined || flying.length > 0;
        if (racing && scene.sibling === "patient") return;
        const mine = jar.cookies.filter(k => !k.hostOnly), what = roll();
        moves++;
        if (what < 0.5 || (mine.length === 0 && what < 0.8)) {
            const old = scene.olderTokens && chance(0.7);
            let token: string;
            if (old && scene.older && chance(0.3)) { const got = await open(mallory, false); oldSessions.add(got.id); token = got.token; }
            else token = old ? pick(hoard).token : (await open(mallory, true)).token;
            const respelled = jar.cookies.find(k => k.hostOnly && k.name === name && k.value.startsWith("%"))?.value;
            // The spelling a question leaves is known to whoever knows the token.
            const guess = hoard.map(known => `%${known.token.charCodeAt(0).toString(16)}${known.token.slice(1)}`).find(value => value === respelled);
            const value = guess && chance(0.5) ? guess : pick([token, token, token, token, `%${token.charCodeAt(0).toString(16)}${token.slice(1)}`, "", "%zz", "-"]);
            const path = pick(["/", "/auth", "/auth", "/auth/", "/auth/refresh"]);
            // A browser refuses `__Host-…` from another host, and takes it with a no-break space in front.
            const disguised = world.trusted && chance(0.15) ? `\u00a0${world.trusted}${chance(0.3) ? "_trial" : ""}` : undefined;
            jar.toss(disguised ?? (chance(0.9) ? name : "__corabase_refresh"), value, disguised ? "/" : path, 90 * 86_400);
            log.push(`sibling sets ${disguised ? "a disguised " : ""}${value.slice(0, 7)} (${old ? "0.43" : "this release"}) at ${path}`);
        } else if (what < 0.8) {
            const gone = pick(mine);
            jar.toss(gone.name, "", gone.path, 0);
            log.push(`sibling removes ${gone.value.slice(0, 7)} at ${gone.path}`);
        } else if (scene.sibling === "racing") {
            const all = chance(0.3), victims = all ? [...jar.cookies] : jar.cookies.length > 0 ? [pick(jar.cookies)] : [];
            jar.cookies = jar.cookies.filter(k => !victims.includes(k));
            log.push(`sibling overflows the jar: ${victims.map(k => k.name).join(", ")} dropped`);
            if (victims.some(k => k.hostOnly) && !firm()) excuses.add("sibling removed the cookie");
        }
        if (racing) {
            raced = true;
            if (!firm()) excuses.add("sibling removed the cookie");
        }
    };

    for (let step = 0; step < steps && !ended(); step++) {
        const x = roll(), idle = crossing ? !flying.some(f => f.kind !== "refresh") : flying.length === 0;
        if (flying.length > 0 && x < 0.6) {
            const q = pick(flying);
            if (!q.cookies && chance(0.5)) {
                depart(q);
            } else if (!q.answer) {
                if (chance(0.04)) { flying.splice(flying.indexOf(q), 1); log.push(`${q.kind} never arrives`); } else await answer(q);
            } else if (chance(0.08)) {
                flying.splice(flying.indexOf(q), 1);
                log.push(`the answer to ${q.kind} is lost`);
            } else await land(q);
        } else if (x < 0.74) {
            // Two tabs restored together, as often as one.
            for (let tabs = chance(0.5) ? 2 : 1; tabs > 0 && flying.length < 2 && (crossing || !flying.some(f => f.kind !== "refresh")); tabs--) {
                flying.push(send("refresh", "/auth/refresh", chance(0.5) ? {} : { probe: true }));
            }
        } else if (x < 0.84) {
            if (idle) {
                signs++;
                const y = roll();
                if (y < 0.45) flying.push(send("sign-in", "/auth/login", { email: pick(PEOPLE), password: PASSWORD }));
                else if (y < 0.55) flying.push(send("guest", "/auth/anonymous"));
                else if (y < 0.65 && access) flying.push(send("upgrade", "/auth/anonymous/link", { email: `${randomUUID()}@x.test`, password: PASSWORD }));
                else flying.push(send("sign-out", "/auth/logout"));
            }
        } else if (x < 0.90) {
            const ms = pick([SECOND, 5 * SECOND, 11 * SECOND, 61 * SECOND, 61 * SECOND, DAY + SECOND, ...(chance(0.2) ? [31 * DAY] : [])]);
            // Asked, and the answer not yet in: the note of it lasts a day.
            if (ms > DAY && question()) day = true;
            // Renewed, and the browser does not know: what another tab still has opens nothing by then.
            if (scene.older && ms > 10 * SECOND && flying.some(f => f.kind === "refresh" && f.answer?.session)) late = true;
            pass(ms);
            log.push(`${ms / SECOND} seconds later`);
            if (ms >= DAY) flying.length = 0;
        } else if (scene.sibling !== "none") {
            if (chance(0.1) && flying.length < 2 && (crossing || !flying.some(f => f.kind !== "refresh"))) {
                flying.push(send("refresh", `/auth/refresh${pick(["", "?cookie=set", "?cookie=again"])}`, {}, pick([SIBLING, SIBLING, "http://evil.example.test", "null"])));
                log.push(`sibling posts a form from ${flying.at(-1)?.forged}`);
            } else await tamper();
        }
        if (!ended()) await reload();
    }
    return outcome;
}
