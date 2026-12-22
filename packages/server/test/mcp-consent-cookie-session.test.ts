/**
 * Consenting to an MCP client as the account the app is signed in with, in
 * cookie mode, the default: the real client, the real auth routes, the page's
 * own script and the real OAuth routes, over one browser's cookie jar.
 *
 * This is the only way in for someone who signs in with Google, GitHub or an
 * email link: the page's form takes a password, and they have none.
 */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { createCorabaseClient, type AuthStorage } from "@corabase/client";
import { configureJwt } from "../src/auth/jwt";
import { base32Decode, generateTotp } from "../src/auth/mfa";
import type { HonoEnv } from "../src/api/types";
import { createOAuthRoutes, grantIdentityFromRepository } from "../src/mcp/oauth-routes";
import { mountConsentPage } from "./helpers/consent-page-dom";
import { honoRouter } from "./helpers/hono-router";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";
import { JWT_SECRET, memoryStore, REDIRECT } from "./helpers/mcp-harness";

jest.mock("../src/utils/logger", () => ({ logger: { info() {}, warn() {}, error() {}, debug() {} } }));

const ORIGIN = "https://app.example.com";
const VERIFIER = "v".repeat(43);

beforeAll(() => configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" }));

async function browserWorld() {
    const world = await identityWorld({ cookieAuth: {} });
    const store = memoryStore();
    const app = new Hono<HonoEnv>();
    app.route("/api/auth", honoRouter(world.adapter.createAuthRoutes?.()));
    app.route("/api/oauth", createOAuthRoutes({
        store, publicUrl: ORIGIN, mcpPath: "/mcp", authBasePath: "/api/auth", allowDynamicRegistration: true,
        identity: grantIdentityFromRepository(world.store.repo())
    }));

    let cookie = "";
    let online = true;
    const storage = new Map<string, string>();
    const clientStorage: AuthStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => { storage.set(key, value); },
        removeItem: key => { storage.delete(key); }
    };
    const request = async (path: string, init: RequestInit = {}) => {
        if (!online) throw new TypeError("Failed to fetch");
        const headers = new Headers(init.headers);
        if (cookie) headers.set("Cookie", cookie);
        const res = await app.request(path.replace(ORIGIN, ""), { ...init, headers, credentials: undefined, mode: undefined });
        for (const line of res.headers.getSetCookie()) cookie = /Max-Age=0/.test(line) ? "" : line.split(";")[0];
        return res;
    };
    /** The app open in a tab, once it knows who is signed in. */
    const tab = async () => {
        const client = createCorabaseClient({
            baseUrl: ORIGIN,
            fetch: (input, init) => request(String(input), init),
            auth: { storage: clientStorage, authFlowMode: "cookie", autoRefresh: false }
        });
        await client.auth.isInitialized();
        return client;
    };

    const registration = await app.request("/api/oauth/register", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" })
    });
    const { client_id: clientId } = await registration.json() as { client_id: string };
    const clock = { ahead: 0 };
    const authorizeQuery = () => new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: REDIRECT, resource: `${ORIGIN}/mcp`,
        code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"), code_challenge_method: "S256"
    });
    const openConsent = async () => {
        const res = await app.request(`/api/oauth/authorize?${authorizeQuery()}`);
        const html = await res.text();
        const send = async ({ url, init }: { url: string; init: Record<string, unknown> }) => {
            const answer = await request(url, {
                method: String(init.method ?? "GET"), headers: init.headers as Record<string, string>,
                ...(init.body === undefined ? {} : { body: String(init.body) })
            });
            const text = await answer.text();
            return { status: answer.status, body: text ? JSON.parse(text) : null };
        };
        const page = mountConsentPage(html, send, storage, { probe: send, clock });
        await page.ready();
        return {
            ...page,
            /** Whose grant the submitted form makes, or null when none was submitted. */
            async granted(): Promise<string | null> {
                if (!page.el("consent").submitted) return null;
                const decision = await app.request("/api/oauth/authorize/decision", {
                    method: "POST",
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body: new URLSearchParams({
                        request_token: /name="request_token" value="([^"]+)"/.exec(html)?.[1] ?? "",
                        session_token: page.el("session_token").value,
                        decision: page.el("decision").value
                    })
                });
                const code = new URL(decision.headers.get("location") ?? ORIGIN).searchParams.get("code");
                return code ? (await store.consumeAuthorizationCode(code))?.uid ?? null : null;
            }
        };
    };
    /** Post an Allow with this session, past the page's script; where it redirects to. */
    const decide = async (sessionToken: string): Promise<string> => {
        const page = await app.request(`/api/oauth/authorize?${authorizeQuery()}`);
        const res = await app.request("/api/oauth/authorize/decision", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                request_token: /name="request_token" value="([^"]+)"/.exec(await page.text())?.[1] ?? "",
                session_token: sessionToken,
                decision: "allow"
            })
        });
        return res.headers.get("location") ?? "";
    };
    return {
        decide, world, storage, clientStorage, fetch: request, clock, tab, openConsent,
        setOnline: (value: boolean) => { online = value; }
    };
}

describe("consenting as the account signed in through the refresh cookie", () => {
    it("offers it, grants as it, and leaves the app signed in", async () => {
        const browser = await browserWorld();
        const { user } = await browser.world.member("ada@example.com");
        await (await browser.tab()).auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);

        const page = await browser.openConsent();
        expect([page.el("current").hidden, page.el("current_email").textContent]).toEqual([false, "ada@example.com"]);
        await page.submit();
        expect(await page.granted()).toBe(user.uid);

        const reloaded = await (await browser.tab()).auth.refreshSession();
        expect(reloaded.user.uid).toBe(user.uid);
    });

    it("asks a session without the account's second factor for its code, and grants once it is given", async () => {
        const browser = await browserWorld();
        const { user, tokens } = await browser.world.member("ada@example.com");
        const client = await browser.tab();
        await client.auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);
        // Turned on in this session, which stays one that never presented it.
        const { factor, totp } = await client.auth.mfa.enroll({ password: MEMBER_PASSWORD });
        const secret = base32Decode(totp.secret);
        await client.auth.mfa.verify(factor.id, generateTotp(secret));

        // Posted by hand, past the page.
        expect(await browser.decide(tokens.accessToken)).toMatch(/error=access_denied.*second\+factor/);

        const page = await browser.openConsent();
        await page.submit();
        expect(await page.granted()).toBeNull();
        expect([page.el("mfa").hidden, page.el("mfa_code").required, page.el("error").textContent]).toEqual([false, true, ""]);
        const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
        try {
            page.el("mfa_code").value = generateTotp(secret);
        } finally {
            clock.mockRestore();
        }
        await page.submit();
        expect(await page.granted()).toBe(user.uid);
    });

    it("leaves the code step for another account when asked to", async () => {
        const browser = await browserWorld();
        const { user } = await browser.world.member("ada@example.com");
        const bob = await browser.world.member("bob@example.com");
        await (await browser.tab()).auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);
        const repo = browser.world.store.repo();
        await repo.verifyMfaFactor((await repo.createMfaFactor(user.uid, "totp", "secret")).id);

        const page = await browser.openConsent();
        await page.submit();
        expect(page.el("mfa").hidden).toBe(false);
        page.click("other");
        expect([page.el("mfa").hidden, page.el("mfa_code").required, page.el("signin").hidden, page.el("allow").textContent]).toEqual([true, false, false, "Allow"]);
        page.el("email").value = "bob@example.com";
        page.el("password").value = MEMBER_PASSWORD;
        await page.submit();
        expect(await page.granted()).toBe(bob.user.uid);
    });

    it("asks for a sign-in when there is none", async () => {
        const page = await (await browserWorld()).openConsent();
        expect([page.el("current").hidden, page.el("signin").hidden]).toEqual([true, false]);
        expect(page.probes).toHaveLength(1);
    });

    it("does not offer an account signed out of while offline", async () => {
        const browser = await browserWorld();
        await browser.world.member("ada@example.com");
        const client = await browser.tab();
        await client.auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);
        browser.setOnline(false);
        await client.auth.signOut();
        browser.setOnline(true);
        expect(browser.storage.get("corabase_signed_out")).toBeTruthy();

        const page = await browser.openConsent();
        expect([page.el("current").hidden, page.el("signin").hidden]).toEqual([true, false]);
    });

    it("never grants as an account that signed in after the page was shown, until it is shown", async () => {
        const browser = await browserWorld();
        const ada = await browser.world.member("ada@example.com");
        const bob = await browser.world.member("bob@example.com");
        await (await browser.tab()).auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);
        const fresh = await browser.openConsent();
        const stale = await browser.openConsent();
        await (await browser.tab()).auth.signInWithEmail("bob@example.com", MEMBER_PASSWORD);

        await fresh.submit();
        expect(await fresh.granted()).toBe(ada.user.uid);

        browser.clock.ahead = 3_600_000;
        await stale.submit();
        expect(await stale.granted()).toBeNull();
        expect(stale.el("current_email").textContent).toBe("bob@example.com");
        browser.clock.ahead = 0;
        await stale.submit();
        expect(await stale.granted()).toBe(bob.user.uid);
    });

    it("renews a session kept in storage as itself, whoever the cookie belongs to", async () => {
        const browser = await browserWorld();
        // `member` signs in with no browser, so its tokens come back redacted: sign in again for the body's.
        await browser.world.member("ada@example.com");
        const stored = createCorabaseClient({
            baseUrl: ORIGIN,
            fetch: (input, init) => browser.fetch(String(input), init),
            auth: { storage: browser.clientStorage, authFlowMode: "json", autoRefresh: false }
        });
        const ada = await stored.auth.signInWithEmail("ada@example.com", MEMBER_PASSWORD);
        await browser.world.member("bob@example.com");
        await (await browser.tab()).auth.signInWithEmail("bob@example.com", MEMBER_PASSWORD);

        const page = await browser.openConsent();
        expect(page.el("current_email").textContent).toBe("ada@example.com");
        browser.clock.ahead = 3_600_000;
        await page.submit();
        expect(await page.granted()).toBe(ada.user.uid);
        // And the frontend can still renew it.
        expect((await stored.auth.refreshSession()).user.uid).toBe(ada.user.uid);
    });
});
