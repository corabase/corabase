/**
 * An app on a sibling host can set a cookie on the domain they share, under
 * the refresh cookie's name and with a longer path, and the browser sends it
 * first. The next refresh signed the visitor in to the account whose token it
 * held, and what they saved landed there.
 *
 * Driven through a cookie jar that keeps and sends cookies as a browser does.
 */
import { randomBytes, randomUUID } from "crypto";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import type { CookieAuthConfig } from "../src/auth/routes";
import { configureJwt, hashRefreshToken } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "tossed-refresh-cookie-secret-at-least-32-chars", accessExpiresIn: "1h" }));

interface Cookie { name: string; value: string; domain: string; hostOnly: boolean; path: string }

const HOST = "shop.example.test";

/** A browser on `https://shop.example.test`, as far as cookies go. */
class Browser {
    jar: Cookie[] = [];
    origin: string | undefined = `https://${HOST}`;
    /** What a form of another page's says of itself, in place of a fetch of the app's own. */
    form: Record<string, string> = {};
    /** Another server that answers a request to this address in place of this one. */
    answeredBy: (url: string) => (() => Promise<void>) | undefined = () => undefined;
    constructor(private app: { request(url: string, init: RequestInit): Response | Promise<Response> }) {}

    private put(cookie: Cookie, gone: boolean) {
        const same = (k: Cookie) => k.name === cookie.name && k.domain === cookie.domain && k.hostOnly === cookie.hostOnly && k.path === cookie.path;
        const at = this.jar.findIndex(same);
        if (gone) { if (at >= 0) this.jar.splice(at, 1); }
        else if (at >= 0) this.jar[at] = cookie;
        else this.jar.push(cookie);
    }
    /** What `document.cookie = …` on evil.example.test does. */
    toss(name: string, value: string, path: string) {
        this.put({ name, value, domain: "example.test", hostOnly: false, path }, false);
    }
    receive(line: string) {
        const [pair, ...rest] = line.split("; ");
        const attr = (key: string) => rest.find(part => part.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
        const name = pair.slice(0, pair.indexOf("="));
        if (name.startsWith("__Host-") && (attr("domain") || attr("path") !== "/" || !rest.includes("Secure"))) return;
        this.put({ name, value: pair.slice(name.length + 1), domain: attr("domain") ?? HOST, hostOnly: !attr("domain"), path: attr("path") ?? "/" }, attr("max-age") === "0");
    }
    has(name: string) { return this.jar.some(cookie => cookie.name === name && cookie.hostOnly); }

    async post(path: string, body: unknown = {}): Promise<{ status: number; who?: string; code?: string }> {
        let url = `https://${HOST}${path}`;
        for (let hops = 0; hops < 4; hops++) {
            const elsewhere = this.answeredBy(url);
            if (elsewhere) { await elsewhere(); return { status: 200 }; }
            const { pathname } = new URL(url);
            const sent = this.jar.filter(k => k.path === "/" || pathname === k.path || pathname.startsWith(`${k.path}/`))
                .sort((a, b) => b.path.length - a.path.length);
            const res = await this.app.request(url, {
                method: "POST",
                headers: {
                    host: HOST, "content-type": "application/json",
                    cookie: sent.map(k => `${k.name}=${k.value}`).join("; "),
                    ...(this.origin ? { origin: this.origin, "sec-fetch-site": "same-origin" } : {}),
                    ...this.form
                },
                body: JSON.stringify(body)
            });
            for (const line of res.headers.getSetCookie()) this.receive(line);
            if (res.status === 307) { url = new URL(res.headers.get("location") ?? "", url).href; continue; }
            const text = await res.text();
            const json = text ? JSON.parse(text) : {};
            return { status: res.status, who: json.user?.email, code: json.error?.code };
        }
        throw new Error("redirected without end");
    }
    /** What a page load does. */
    load() { return this.post("/auth/refresh", { probe: true }); }
}

async function world(cookieAuth: CookieAuthConfig = {}) {
    const w = await identityWorld({ limiters: createAuthLimiters(), cookieAuth });
    const victim = await w.member("victim@corp.com");
    const mallory = await w.member("mallory@corp.com");
    /** A session as a release before this one opened it, or carried it on. */
    const older = async (uid: string, sessionId: string = randomUUID()) => {
        const token = randomBytes(40).toString("hex");
        await w.repository.createRefreshToken(uid, await hashRefreshToken(token), new Date(Date.now() + 86_400_000), "ua", "192.0.2.1", { id: sessionId, startedAt: new Date(), aal: "aal1", method: "password" });
        return token;
    };
    const signIn = (browser: Browser, email = "victim@corp.com") => browser.post("/auth/login", { email, password: MEMBER_PASSWORD });
    /** The token of a session Mallory has just opened for themselves, from the answer's body. */
    const fresh = async () => (await (await w.app.request("/auth/login", {
        method: "POST", headers: { "content-type": "application/json", "x-corabase-auth-flow": "json" },
        body: JSON.stringify({ email: "mallory@corp.com", password: MEMBER_PASSWORD })
    })).json()).tokens.refreshToken as string;
    return { ...w, victim, mallory, older, fresh, signIn, browser: () => new Browser(w.app) };
}

const VICTIM = { status: 200, who: "victim@corp.com" };
const NOBODY = { status: 204 };
const LEGACY = "__rb_refresh";

describe("a refresh cookie tossed by a sibling host", () => {
    describe.each(["/auth", "/"])("at %s", path => {
        it.each(["a session of today", "a session of before the upgrade"])("signs nobody in to %s", async kind => {
            const w = await world();
            const token = () => kind === "a session of today" ? w.fresh() : w.older(w.mallory.user.uid);

            const signedOut = w.browser();
            signedOut.toss(LEGACY, await token(), path);
            expect(await signedOut.load()).toMatchObject(NOBODY);
            expect(await signedOut.load()).toMatchObject(NOBODY);

            const signedIn = w.browser();
            await w.signIn(signedIn);
            signedIn.toss(LEGACY, await token(), path);
            for (let i = 0; i < 3; i++) expect(await signedIn.load()).toMatchObject(VICTIM);
            await signedIn.post("/auth/logout");
            expect(await signedIn.load()).toMatchObject(NOBODY);
            // And signs in again beside it.
            await w.signIn(signedIn);
            expect(await signedIn.load()).toMatchObject(VICTIM);
        });

        it("does not take the place of the visitor's own session of before the upgrade", async () => {
            const w = await world();
            const browser = w.browser();
            browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; SameSite=Lax; Secure`);
            browser.toss(LEGACY, await w.older(w.mallory.user.uid), path);
            for (let i = 0; i < 3; i++) expect(await browser.load()).toMatchObject(VICTIM);
        });
    });

    it.each(["\u00a0", "\u3000"])("is not taken for the `__Host-` one by a space that is none, %j", async space => {
        const w = await world();
        const browser = w.browser();
        browser.toss(Buffer.from(`${space}__Host-corabase_refresh`, space < "\u0100" ? "latin1" : "utf8").toString("latin1"), await w.fresh(), "/auth");
        expect(await browser.load()).toMatchObject(NOBODY);
        await w.signIn(browser);
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it.each(["http://evil.example.test", "https://evil.example.test", "null"])("is not traded for the `__Host-` one by a form posted from %s", async origin => {
        const w = await world();
        const browser = w.browser();
        browser.toss(LEGACY, await w.fresh(), "/auth");
        browser.form = { origin, "sec-fetch-site": "cross-site", "content-type": "text/plain" };
        expect(await browser.post("/auth/refresh")).toMatchObject({ status: 401 });
        browser.form = {};
        expect(await browser.load()).toMatchObject(NOBODY);
    });

    it("is not taken for the visitor's own after the answer to the question was lost", async () => {
        const w = await world();
        const browser = w.browser();
        browser.toss(LEGACY, await w.older(w.mallory.user.uid), "/");
        browser.answeredBy = url => url.includes("?") ? async () => {} : undefined;
        await browser.load();
        browser.answeredBy = () => undefined;
        // Long enough ago that the note of the question is gone.
        browser.jar = browser.jar.filter(cookie => cookie.name === LEGACY);
        for (let i = 0; i < 3; i++) expect(await browser.load()).toMatchObject(NOBODY);
    });

    it("does not make a sign-out look up as many tokens as fit in a request", async () => {
        const w = await world();
        const browser = w.browser();
        await w.signIn(browser);
        const cookie = [...browser.jar.map(k => `${k.name}=${k.value}`), ...Array.from({ length: 100 }, () => `${LEGACY}=${randomBytes(40).toString("hex")}`)].join("; ");
        const look = jest.spyOn(w.repository, "findRefreshTokenByHash");
        await w.app.request(`https://${HOST}/auth/logout`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
        expect(look.mock.calls.length).toBeLessThan(10);
        expect(w.store.refreshTokens.filter(row => row.uid === w.victim.user.uid && !row.revoked)).toHaveLength(1);
    });

    it.each(["/auth/refresh", "/auth/logout"])("signs nobody in while another tab is answered by %s", async path => {
        const w = await world();
        const browser = w.browser();
        browser.toss(LEGACY, await w.older(w.mallory.user.uid), "/");
        let answered = false;
        const { request } = w.app;
        w.app.request = async (url, init) => {
            if (String(url).includes("?") && !answered) {
                answered = true;
                await browser.post(path);
                init = { ...init, headers: { ...Object(init?.headers), cookie: browser.jar.map(k => `${k.name}=${k.value}`).join("; ") } };
            }
            return request(url, init);
        };
        for (let i = 0; i < 2; i++) expect(await browser.load()).toMatchObject(NOBODY);
        expect(answered).toBe(true);
    });

    // The lid closed between the answer to a tab and what it sends next.
    it("signs nobody in to a tab that goes on hours after another was answered", async () => {
        const w = await world();
        const token = await w.older(w.mallory.user.uid);
        const refresh = (url: string, cookies: string[]) => w.app.request(`https://${HOST}${url}`, {
            method: "POST", headers: { "content-type": "application/json", origin: `https://${HOST}`, cookie: cookies.join("; ") }, body: JSON.stringify({ probe: true })
        });
        const kept = (res: Response) => res.headers.getSetCookie().filter(line => Number(/Max-Age=(\d+)/.exec(line)?.[1]) > 3600).map(line => line.split(";")[0]);
        const asked = await refresh("/auth/refresh", [`${LEGACY}=${token}`]);
        const answered = await refresh("/auth/refresh?cookie=set", [`${LEGACY}=${token}`, ...kept(asked)]);
        expect(answered.status).toBe(204);
        expect((await refresh("/auth/refresh?cookie=set", [`${LEGACY}=${token}`, ...kept(answered)])).status).not.toBe(200);
    });

    it("is not taken for the visitor's own under a respelling, twice over", async () => {
        const w = await world();
        const browser = w.browser();
        const token = await w.older(w.mallory.user.uid);
        browser.toss(LEGACY, token, "/");
        browser.toss(LEGACY, `%${token.charCodeAt(0).toString(16)}${token.slice(1)}`, "/auth");
        expect(await browser.load()).toMatchObject(NOBODY);
        expect(await browser.load()).toMatchObject(NOBODY);
    });
});

describe("a visitor who is signed in", () => {
    // A sibling host can fill the jar until the browser drops the plain cookie
    // and keeps the other, and can take its own away while the question is out.
    it("is not handed a session older than theirs in place of the plain cookie", async () => {
        const w = await world();
        const token = await w.older(w.mallory.user.uid);
        for (const row of w.store.refreshTokens) row.createdAt = new Date(Date.now() - 60_000);
        const browser = w.browser();
        await w.signIn(browser);
        browser.jar = browser.jar.filter(cookie => cookie.name !== LEGACY);
        browser.toss(LEGACY, token, "/");
        browser.answeredBy = url => {
            if (url.includes("?")) browser.jar = browser.jar.filter(cookie => cookie.value !== token);
            return undefined;
        };
        for (let i = 0; i < 2; i++) expect(await browser.load()).toMatchObject(VICTIM);
    });
});

describe("a session of before the upgrade", () => {
    it.each<[string, CookieAuthConfig]>([
        ["the default cookie", {}],
        ["a project's own name", { cookieName: "app_session" }],
        ["a path of its own", { path: "/auth" }],
        ["a cookie shared by a domain", { domain: "example.test" }],
        ["plain http", { secure: false }]
    ])("goes on: %s", async (_name, config) => {
        const w = await world(config);
        const browser = w.browser();
        const attributes = `Path=${config.path ?? "/"}; HttpOnly; SameSite=Lax${config.secure === false ? "" : "; Secure"}${config.domain ? `; Domain=${config.domain}` : ""}`;
        browser.receive(`${config.cookieName ?? LEGACY}=${await w.older(w.victim.user.uid)}; ${attributes}`);
        for (let i = 0; i < 3; i++) expect(await browser.load()).toMatchObject(VICTIM);
        await browser.post("/auth/logout");
        expect(await browser.load()).toMatchObject(NOBODY);
    });

    it("goes on in two tabs that load at once", async () => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        expect(await Promise.all([browser.load(), browser.load()])).toMatchObject([VICTIM, VICTIM]);
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("goes on when the database failed while the browser answered the question", async () => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        browser.answeredBy = url => {
            if (url.includes("?")) jest.spyOn(w.repository, "getUserById").mockRejectedValueOnce(new Error("connection reset"));
            return undefined;
        };
        expect((await browser.load()).status).toBeGreaterThanOrEqual(500);
        browser.answeredBy = () => undefined;
        for (let i = 0; i < 2; i++) expect(await browser.load()).toMatchObject(VICTIM);
        expect(browser.jar.map(cookie => cookie.name).sort()).toEqual(["__Host-corabase_refresh", LEGACY]);
    });

    // One tossed for `/refresh` alone is not sent to `/logout`.
    it.each([[["/"]], [["/", "/auth/refresh"]]])("ends with a sign-out while the question is out, for good, cookies tossed at %j", async paths => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        const planted = await w.older(w.mallory.user.uid);
        for (const path of paths) browser.toss(LEGACY, path === "/" ? planted : await w.older(w.mallory.user.uid), path);
        browser.answeredBy = url => url.includes("?") ? async () => {} : undefined;
        await browser.load();
        browser.answeredBy = () => undefined;
        await browser.post("/auth/logout");
        browser.toss(LEGACY, `%${planted.charCodeAt(0).toString(16)}${planted.slice(1)}`, "/auth");
        expect(await browser.load()).toMatchObject(NOBODY);
        // The first is the session `member()` opened.
        expect(w.store.refreshTokens.filter(row => row.uid === w.victim.user.uid && !row.revoked)).toHaveLength(1);
    });

    it("goes on for a program that keeps cookies and names no origin", async () => {
        const w = await world();
        const program = w.browser();
        program.origin = undefined;
        program.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/`);
        for (let i = 0; i < 2; i++) expect(await program.load()).toMatchObject(VICTIM);
    });

    it("goes on behind a proxy that follows the redirect itself, and keeps no cookies", async () => {
        const w = await world();
        const token = await w.older(w.victim.user.uid);
        const send = (url: string) => w.app.request(url, {
            method: "POST", headers: { host: HOST, "content-type": "application/json", origin: `https://${HOST}`, cookie: `${LEGACY}=${token}` }, body: "{}"
        });
        const asked = await send(`https://${HOST}/auth/refresh`);
        expect(asked.status).toBe(307);
        const res = await send(new URL(asked.headers.get("location") ?? "", `https://${HOST}/auth/refresh`).href);
        expect(await res.json()).toMatchObject({ user: { email: "victim@corp.com" } });
    });

    it("goes on for a browser on http://localhost that keeps no __Host- cookie", async () => {
        const w = await world();
        const browser = w.browser();
        browser.origin = "http://localhost:5173";
        await w.signIn(browser);
        for (let i = 0; i < 3; i++) {
            browser.jar = browser.jar.filter(cookie => !cookie.name.startsWith("__Host-"));
            expect(await browser.load()).toMatchObject(VICTIM);
        }
    });
});

describe("an older server beside this one", () => {
    /** It reads and writes only the old name. */
    async function olderServerRefreshes(w: Awaited<ReturnType<typeof world>>, browser: Browser) {
        const cookie = browser.jar.find(k => k.name === LEGACY && k.hostOnly);
        const row = await w.repository.findRefreshTokenByHash(await hashRefreshToken(decodeURIComponent(cookie?.value ?? "")));
        if (!row) throw new Error("the older server would have refused");
        await w.repository.markRefreshTokenRotated?.(row.tokenHash);
        for (const kept of w.store.refreshTokens) if (kept.rotatedAt) kept.rotatedAt = new Date(Date.now() - 60_000);
        browser.receive(`${LEGACY}=${await w.older(row.uid, row.sessionId)}; Path=/; HttpOnly; SameSite=Lax; Secure`);
    }

    it("carries the session on, and hands it back", async () => {
        const w = await world();
        const browser = w.browser();
        await w.signIn(browser);
        await olderServerRefreshes(w, browser);
        browser.toss(LEGACY, await w.older(w.mallory.user.uid), "/auth");
        expect(await browser.load()).toMatchObject(VICTIM);
        await olderServerRefreshes(w, browser);
        await olderServerRefreshes(w, browser);
        // The row this server's own cookie names is long gone by now.
        w.store.refreshTokens = w.store.refreshTokens.filter(row => !row.rotatedAt);
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("answers for a browser this one has asked, and hands the session back", async () => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        browser.answeredBy = url => url.includes("?") ? () => olderServerRefreshes(w, browser) : undefined;
        await browser.load();
        browser.answeredBy = () => undefined;
        for (let i = 0; i < 3; i++) expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("renews the session for another tab while this one asks", async () => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        let renewed = false;
        const { request } = w.app;
        w.app.request = async (url, init) => {
            if (String(url).includes("?") && !renewed) {
                renewed = true;
                await olderServerRefreshes(w, browser);
                init = { ...init, headers: { ...Object(init?.headers), cookie: browser.jar.map(k => `${k.name}=${k.value}`).join("; ") } };
            }
            return request(url, init);
        };
        expect(await browser.load()).toMatchObject(VICTIM);
        expect(renewed).toBe(true);
    });

    // A request that hung for as long as the reuse window, on a phone changing
    // networks, shows a token that opens nothing any more.
    it("renews the session for another tab before a slow request of this one is read", async () => {
        const w = await world();
        const browser = w.browser();
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        const sent = browser.jar.map(k => `${k.name}=${k.value}`).join("; ");
        await olderServerRefreshes(w, browser);
        const slow = await w.app.request(`https://${HOST}/auth/refresh`, {
            method: "POST", headers: { "content-type": "application/json", origin: `https://${HOST}`, cookie: sent }, body: "{}"
        });
        expect(slow.status).toBe(401);
        for (const line of slow.headers.getSetCookie()) browser.receive(line);
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("reads the session of a browser this one has begun to ask about", async () => {
        const w = await world();
        const browser = w.browser();
        const token = await w.older(w.victim.user.uid);
        browser.receive(`${LEGACY}=${token}; Path=/; HttpOnly; Secure`);
        const res = await w.app.request(`https://${HOST}/auth/refresh`, {
            method: "POST", headers: { "content-type": "application/json", origin: `https://${HOST}`, cookie: `${LEGACY}=${token}` }, body: "{}"
        });
        expect(res.status).toBe(307);
        for (const line of res.headers.getSetCookie()) browser.receive(line);
        expect(decodeURIComponent(browser.jar.find(k => k.name === LEGACY)?.value ?? "")).toBe(token);
        // The answer lost, and the page loaded again hours later.
        expect(Number(/_trial=[^;]*;.*Max-Age=(\d+)/.exec(res.headers.getSetCookie().join("\n"))?.[1])).toBeGreaterThan(3600);
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it.each([["none"], ["one as new"], ["one from before"]])("signs in to another account over a session of this one, a cookie tossed: %s", async tossed => {
        const w = await world();
        const browser = w.browser();
        const old = await w.older(w.mallory.user.uid);
        for (const row of w.store.refreshTokens) row.createdAt = new Date(Date.now() - 60_000);
        await w.signIn(browser, "mallory@corp.com");
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        if (tossed !== "none") browser.toss(LEGACY, tossed === "one as new" ? await w.older(w.mallory.user.uid) : old, "/");
        for (let i = 0; i < 3; i++) expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("does not lose the session to a question that arrives after it was renewed", async () => {
        const w = await world();
        const browser = w.browser();
        const token = await w.older(w.victim.user.uid);
        browser.receive(`${LEGACY}=${token}; Path=/; HttpOnly; Secure`);
        const late = await w.app.request(`https://${HOST}/auth/refresh`, {
            method: "POST", headers: { "content-type": "application/json", origin: `https://${HOST}`, cookie: `${LEGACY}=${token}` }, body: "{}"
        });
        expect(await browser.load()).toMatchObject(VICTIM);
        for (const line of late.headers.getSetCookie()) browser.receive(line);
        for (const kept of w.store.refreshTokens) if (kept.rotatedAt) kept.rotatedAt = new Date(Date.now() - 60_000);
        for (let i = 0; i < 2; i++) expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("keeps the session it opened when a sibling host sets the value of an empty note", async () => {
        const w = await world();
        const browser = w.browser();
        browser.toss(LEGACY, await w.older(w.mallory.user.uid), "/");
        expect(await browser.load()).toMatchObject(NOBODY);
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        browser.toss(LEGACY, browser.jar.find(cookie => cookie.name.endsWith("_trial"))?.value ?? "", "/");
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it.each([["goes on"], ["has ended"]])("keeps the session it opened when a sibling host posts a form, and the one before it %s", async before => {
        const w = await world();
        const browser = w.browser();
        await w.signIn(browser, "mallory@corp.com");
        for (const row of w.store.refreshTokens) {
            row.createdAt = new Date(Date.now() - 60_000);
            row.revoked = before === "has ended";
        }
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        browser.form = { origin: "https://evil.example.test", "sec-fetch-site": "same-site", "content-type": "text/plain" };
        expect(await browser.post("/auth/refresh")).toMatchObject({ status: 401, code: "NO_SESSION" });
        browser.form = {};
        expect(await browser.load()).toMatchObject(VICTIM);
    });

    it("opens a session after one this server had ended", async () => {
        const w = await world();
        const browser = w.browser();
        await w.signIn(browser);
        for (const row of w.store.refreshTokens) row.revoked = true;
        browser.receive(`${LEGACY}=${await w.older(w.victim.user.uid)}; Path=/; HttpOnly; Secure`);
        expect(await browser.load()).toMatchObject(VICTIM);
    });
});

describe("the cookies a sign-in leaves", () => {
    const left = async (config: CookieAuthConfig) => {
        const w = await world(config);
        const browser = w.browser();
        await w.signIn(browser);
        return browser.jar.map(cookie => cookie.name).sort();
    };
    it("are one no other host can set, and the one an older server reads", async () => {
        expect(await left({})).toEqual(["__Host-corabase_refresh", LEGACY]);
        expect(await left({ cookieName: "app_session" })).toEqual(["__Host-app_session", "app_session"]);
    });
    it("are only the old one where the browser would refuse the other", async () => {
        expect(await left({ domain: "example.test" })).toEqual([LEGACY]);
        expect(await left({ secure: false })).toEqual([LEGACY]);
        expect(await left({ cookieName: "__Host-mine" })).toEqual(["__Host-mine"]);
    });
    it("keep two backends on one host apart by their paths", async () => {
        const [one, two] = [await left({ path: "/one" }), await left({ path: "/two" })];
        expect(one).toHaveLength(2);
        expect(one[0]).not.toBe(two[0]);
    });
});
