/**
 * The consent screen's own behaviour: what a person reads, and what the inline
 * script does with each answer the auth routes can give it.
 *
 * The script is run for real, in a `vm` context, against a small stand-in for
 * the handful of DOM calls it makes. That is deliberate: the bugs this file
 * exists for were in the script's reading of response bodies (an error object
 * rendered as "[object Object]", an `MFA_REQUIRED` answer with no way forward),
 * and only running the script reaches them.
 */
import { consentPageHeaders, formActionSource, renderConsentPage, type ConsentPageParams } from "../src/mcp/consent-page";
import { mountConsentPage as mount, type ConsentPageOptions, type Responder } from "./helpers/consent-page-dom";

const BASE: ConsentPageParams = {
    clientName: "Claude",
    scope: "data:read",
    scopeDescriptions: [{ scope: "data:read", description: "Read your data" }],
    requestToken: "rt",
    loginUrl: "/api/auth/login",
    mfaChallengeUrl: "/api/auth/mfa/challenge",
    mfaVerifyUrl: "/api/auth/mfa/challenge/verify",
    decisionUrl: "/api/oauth/authorize/decision",
    refreshUrl: "/api/auth/refresh",
    resource: "https://app.example.com/mcp",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    nonce: "n1"
};

const SIGNED_IN = { status: 200, body: { user: { uid: "u1" }, tokens: { accessToken: "session-token" } } };

describe("consent page: sign-in errors are shown as the server words them", () => {
    it("shows the canonical error envelope's message, not [object Object]", async () => {
        const page = mount(renderConsentPage(BASE), () => ({
            status: 401,
            body: { error: { message: "Invalid email or password.", code: "INVALID_CREDENTIALS" } }
        }));
        page.el("email").value = "a@b.c";
        page.el("password").value = "pw";
        await page.submit();

        expect(page.el("error").textContent).toBe("Invalid email or password.");
        expect(page.el("consent").submitted).toBe(0);
        expect(page.el("allow").disabled).toBe(false);
    });

    it("reads the flat spellings a transformed auth response may use", async () => {
        for (const body of [{ error: "Account locked." }, { message: "Account locked." }, { error: "x", error_description: "Account locked." }]) {
            const page = mount(renderConsentPage(BASE), () => ({ status: 401, body }));
            await page.submit();
            expect(page.el("error").textContent).toBe("Account locked.");
        }
    });

    it("says sign-in failed when the answer is not JSON at all", async () => {
        const page = mount(renderConsentPage(BASE), () => ({ status: 502, text: "<html>Bad gateway</html>" }));
        await page.submit();
        expect(page.el("error").textContent).toBe("Sign-in failed (HTTP 502).");
    });

    it("posts the session token and submits the decision on a plain sign-in", async () => {
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN);
        page.el("email").value = "a@b.c";
        page.el("password").value = "pw";
        await page.submit();

        expect(page.calls.map(c => c.url)).toEqual(["/api/auth/login"]);
        expect(page.calls[0].body).toEqual({ email: "a@b.c", password: "pw" });
        expect(page.el("session_token").value).toBe("session-token");
        expect(page.el("consent").submitted).toBe(1);
    });
});

describe("consent page: an account with a second factor can consent", () => {
    const MFA_REQUIRED = {
        status: 401,
        body: {
            error: {
                message: "Multi-factor authentication is required to complete sign-in.",
                code: "MFA_REQUIRED",
                details: { mfaToken: "pending-token", factors: [{ id: "factor-1", factorType: "totp" }] }
            }
        }
    };

    function mfaPage(verify: Responder) {
        return mount(renderConsentPage(BASE), call => {
            if (call.url === BASE.loginUrl) return MFA_REQUIRED;
            if (call.url === BASE.mfaChallengeUrl) return { status: 200, body: { challengeId: "challenge-1", factorId: "factor-1" } };
            return verify(call);
        });
    }

    it("asks for a code after the password, then verifies it with the pending token and submits", async () => {
        const page = mfaPage(() => ({ status: 200, body: { tokens: { accessToken: "aal2-session" } } }));
        expect(page.el("mfa").hidden).toBe(true);

        page.el("email").value = "a@b.c";
        page.el("password").value = "pw";
        await page.submit();

        // The challenge is opened with the pending credential, never a session.
        expect(page.calls[1]).toMatchObject({
            url: "/api/auth/mfa/challenge",
            headers: { Authorization: "Bearer pending-token" },
            body: { factorId: "factor-1" }
        });
        expect(page.el("mfa").hidden).toBe(false);
        expect(page.el("signin").hidden).toBe(true);
        expect(page.el("mfa_code").required).toBe(true);
        expect(page.el("password").required).toBe(false);
        expect(page.el("consent").submitted).toBe(0);
        expect(page.el("error").textContent).toBe("");

        page.el("mfa_code").value = " 123456 ";
        await page.submit();

        expect(page.calls[2]).toMatchObject({
            url: "/api/auth/mfa/challenge/verify",
            headers: { Authorization: "Bearer pending-token" },
            body: { challengeId: "challenge-1", code: "123456" }
        });
        expect(page.el("session_token").value).toBe("aal2-session");
        expect(page.el("consent").submitted).toBe(1);
    });

    it("shows a wrong code's message and lets the person try again", async () => {
        let attempt = 0;
        const page = mfaPage(() => (++attempt === 1
            ? { status: 401, body: { error: { message: "Invalid verification code", code: "INVALID_CODE" } } }
            : { status: 200, body: { tokens: { accessToken: "aal2-session" } } }));
        await page.submit();
        page.el("mfa_code").value = "000000";
        await page.submit();

        expect(page.el("error").textContent).toBe("Invalid verification code");
        expect(page.el("consent").submitted).toBe(0);

        page.el("mfa_code").value = "ABCD-EFGH"; // a recovery code goes to the same route
        await page.submit();
        expect(page.calls.at(-1)?.body).toEqual({ challengeId: "challenge-1", code: "ABCD-EFGH" });
        expect(page.el("consent").submitted).toBe(1);
    });

    it("opens a fresh challenge when the current one is spent", async () => {
        let attempt = 0;
        const page = mfaPage(() => (++attempt === 1
            ? { status: 401, body: { error: { message: "Too many failed attempts for this challenge", code: "CHALLENGE_EXHAUSTED" } } }
            : { status: 200, body: { tokens: { accessToken: "aal2-session" } } }));
        await page.submit();
        page.el("mfa_code").value = "000000";
        await page.submit();

        expect(page.calls.filter(c => c.url === BASE.mfaChallengeUrl)).toHaveLength(2);
        expect(page.el("error").textContent).toContain("Too many failed attempts");
    });

    it("lets a denial through without any credential, at either step", async () => {
        const page = mfaPage(() => SIGNED_IN);
        await page.submit();
        page.click("deny");
        expect(page.el("decision").value).toBe("deny");
        expect(page.el("mfa_code").required).toBe(false);
        expect(page.el("consent").submitted).toBe(1);
    });
});

describe("consent page: what the person is told", () => {
    it("names the host the authorization code is sent to, and says it is not verified", () => {
        const html = renderConsentPage({ ...BASE, clientName: "Claude", redirectUri: "https://claude-connect.example/cb?x=1" });
        expect(html).toContain("claude-connect.example");
        expect(html).toMatch(/not verified/i);
    });

    it("calls a loopback redirect this computer, and shows a private-use scheme whole", () => {
        expect(renderConsentPage({ ...BASE, redirectUri: "http://127.0.0.1:33418/callback" }))
            .toContain("127.0.0.1:33418");
        expect(renderConsentPage({ ...BASE, redirectUri: "http://127.0.0.1:33418/callback" }))
            .toMatch(/this computer/i);
        expect(renderConsentPage({ ...BASE, redirectUri: "com.example.app:/oauth" }))
            .toContain("com.example.app:/oauth");
    });

    it("escapes whatever the redirect carries", () => {
        const html = renderConsentPage({ ...BASE, redirectUri: "com.ex\"<b>.app:/x" });
        expect(html).not.toContain("<b>");
    });

    it("tells an account with no password how to get one", () => {
        const html = renderConsentPage(BASE);
        expect(html).toMatch(/Google, GitHub/);
        expect(html).toMatch(/Forgot password/);
    });
});

describe("consent page: someone signed in to this app in this browser", () => {
    const session = (overrides: Record<string, unknown> = {}) => new Map([["rebase_auth", JSON.stringify({
        accessToken: "console-token",
        refreshToken: "console-refresh",
        expiresAt: Date.now() + 30 * 60_000,
        user: { email: "dev@example.com" },
        ...overrides
    })]]);

    it("is offered that account, and Allow uses its session without a password", async () => {
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, session());

        expect(page.el("current").hidden).toBe(false);
        expect(page.el("current_email").textContent).toBe("dev@example.com");
        expect(page.el("signin").hidden).toBe(true);
        expect(page.el("email").required).toBe(false);
        // Nothing is sent before the press.
        expect(page.calls).toEqual([]);

        await page.submit();
        expect(page.calls).toEqual([]);
        expect(page.el("session_token").value).toBe("console-token");
        expect(page.el("consent").submitted).toBe(1);
    });

    it("renews an expired session first, and hands the new pair back to the frontend", async () => {
        const storage = session({ expiresAt: Date.now() - 1000 });
        const page = mount(renderConsentPage(BASE), () => ({
            status: 200,
            body: { tokens: { accessToken: "renewed", refreshToken: "rotated", accessTokenExpiresAt: 123 } }
        }), storage);

        await page.submit();
        expect(page.calls.map(c => [c.url, c.body])).toEqual([["/api/auth/refresh", { refreshToken: "console-refresh" }]]);
        expect(page.el("session_token").value).toBe("renewed");
        // Handed back under the key it was read from: a frontend built with the
        // pre-rename SDK reads only `rebase_auth`, and would be signed out by a
        // pair moved to `corabase_auth` after its refresh token was rotated.
        expect(JSON.parse(storage.get("rebase_auth")!)).toEqual({
            accessToken: "renewed", refreshToken: "rotated", expiresAt: 123, user: { email: "dev@example.com" }
        });
        expect(storage.has("corabase_auth")).toBe(false);
    });

    it("renews a session kept under corabase_auth in place, and leaves a rebase_auth it did not read alone", async () => {
        const stale = JSON.stringify({ accessToken: "old-frontend", refreshToken: "old-refresh", expiresAt: 1, user: { email: "old@example.com" } });
        const storage = new Map([
            ["corabase_auth", JSON.stringify({ accessToken: "t", refreshToken: "console-refresh", expiresAt: Date.now() - 1000, user: { email: "dev@example.com" } })],
            ["rebase_auth", stale]
        ]);
        const page = mount(renderConsentPage(BASE), () => ({
            status: 200,
            body: { tokens: { accessToken: "renewed", refreshToken: "rotated", accessTokenExpiresAt: 123 } }
        }), storage);

        await page.submit();
        expect(page.calls.map(c => c.body)).toEqual([{ refreshToken: "console-refresh" }]);
        expect(JSON.parse(storage.get("corabase_auth")!)).toMatchObject({ accessToken: "renewed", refreshToken: "rotated" });
        expect(storage.get("rebase_auth")).toBe(stale);
    });

    it("renews in the body-token flow, so a refresh cookie beside it is not read", async () => {
        const page = mount(renderConsentPage(BASE), () => ({ status: 200, body: { tokens: { accessToken: "renewed" } } }),
            session({ expiresAt: Date.now() - 1000 }));
        await page.submit();
        expect(page.calls[0].headers["x-corabase-auth-flow"]).toBe("json");
    });

    it("asks again when another account has signed in there since, and leaves its session alone", async () => {
        const storage = session();
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, storage);
        const other = JSON.stringify({ accessToken: "t2", refreshToken: "r2", expiresAt: Date.now() + 3_600_000, user: { email: "other@example.com" } });
        storage.set("rebase_auth", other);
        await page.submit();
        expect([page.el("consent").submitted, page.el("current_email").textContent]).toEqual([0, "other@example.com"]);
        expect(page.el("error").textContent).toMatch(/has changed/);
        expect(storage.get("rebase_auth")).toBe(other);

        await page.submit();
        expect([page.el("consent").submitted, page.el("session_token").value]).toEqual([1, "t2"]);
    });

    it("falls back to signing in here when the session cannot be renewed", async () => {
        const page = mount(renderConsentPage(BASE),
            () => ({ status: 401, body: { error: { message: "Invalid", code: "INVALID_TOKEN" } } }),
            session({ expiresAt: Date.now() - 1000 }));

        await page.submit();
        expect(page.el("consent").submitted).toBe(0);
        expect(page.el("signin").hidden).toBe(false);
        expect(page.el("email").required).toBe(true);
        expect(page.el("error").textContent).toContain("Sign in below");
    });

    it("can use another account instead", async () => {
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, session());
        page.click("other");
        page.el("email").value = "a@b.c";
        page.el("password").value = "pw";

        await page.submit();
        expect(page.calls.map(c => c.url)).toEqual(["/api/auth/login"]);
    });

    // A custom-scheme redirect (`cursor://…`) opens the application and leaves
    // this page where it was, so everything can be pressed a second time.
    it("submits the second account, not the first, after Use another account", async () => {
        const page = mount(renderConsentPage(BASE),
            call => ({ status: 200, body: { tokens: { accessToken: `token-of-${String(call.body.email)}` } } }), session());
        await page.submit();
        expect(page.el("session_token").value).toBe("console-token");

        page.click("other");
        page.el("email").value = "second@example.com";
        expect(await page.submit()).toBe(true);
        expect(page.el("session_token").value).toBe("token-of-second@example.com");
        expect(page.el("consent").submitted).toBe(2);
    });

    it("does not submit the first account when its renewal is answered after Use another account", async () => {
        let answerRenewal = () => {};
        const page = mount(renderConsentPage(BASE), () => ({
            status: 200, body: { tokens: { accessToken: "renewed", refreshToken: "rotated" } }
        }), session({ expiresAt: Date.now() - 1000 }), { held: new Promise(resolve => { answerRenewal = () => resolve(undefined); }) });
        await page.submit();
        page.click("other");
        expect(page.el("allow").disabled).toBe(false);
        answerRenewal();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(page.el("consent").submitted).toBe(0);
        expect(page.el("session_token").value).toBe("");
    });

    it("keeps Deny a denial when a sign-in is answered after it, and Allow an approval after a Deny", async () => {
        let answer = () => {};
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined,
            { held: new Promise(resolve => { answer = () => resolve(undefined); }) });
        await page.submit();
        page.click("deny");
        answer();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect([page.el("consent").submitted, page.el("decision").value, page.el("session_token").value]).toEqual([1, "deny", ""]);

        await page.submit();
        expect([page.el("consent").submitted, page.el("decision").value]).toEqual([2, "allow"]);
    });

    it("is not offered a stored value that is not a session", async () => {
        for (const raw of ["not json", JSON.stringify({ accessToken: "t" }), JSON.stringify(null)]) {
            const page = mount(renderConsentPage(BASE), () => SIGNED_IN, new Map([["rebase_auth", raw]]));
            await page.ready();
            expect(page.el("current").hidden).toBe(true);
            expect(page.el("signin").hidden).toBe(false);
        }
    });

    it("shows the email as text, never as markup", async () => {
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, session({ user: { email: "<img src=x onerror=alert(1)>" } }));
        expect(page.el("current_email").textContent).toBe("<img src=x onerror=alert(1)>");
    });
});

describe("consent page: someone signed in through the refresh cookie", () => {
    const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
    const session = (uid: string, overrides: { sid?: string; expiresIn?: number; user?: Record<string, unknown> } = {}) => ({
        status: 200,
        body: {
            user: { uid, email: `${uid}@example.com`, ...overrides.user },
            tokens: {
                accessToken: jwt({ uid, sid: overrides.sid ?? `s-${uid}` }),
                refreshToken: "",
                accessTokenExpiresAt: Date.now() + (overrides.expiresIn ?? 3_600_000)
            }
        }
    });
    const uidOf = (token: string) => token ? JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).uid : null;

    it("asks as the SDK does, on this origin, and offers the account the answer names", async () => {
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, { probe: () => session("ada") });
        // Until the answer is in, neither the form nor an account can be pressed.
        expect([page.el("checking").hidden, page.el("signin").hidden, page.el("current").hidden, page.el("allow").disabled])
            .toEqual([false, true, true, true]);
        await page.ready();
        expect(page.probes).toMatchObject([{ url: "/api/auth/refresh", body: { probe: true }, init: { credentials: "same-origin", mode: "same-origin", keepalive: true } }]);
        expect([page.el("checking").hidden, page.el("signin").hidden, page.el("current").hidden, page.el("allow").disabled])
            .toEqual([true, true, false, false]);
        expect(page.el("current_email").textContent).toBe("ada@example.com");
        expect(page.el("email").required).toBe(false);
        // Nothing is granted by looking.
        expect(page.el("consent").submitted).toBe(0);

        await page.submit();
        expect(uidOf(page.el("session_token").value)).toBe("ada");
        expect(page.el("consent").submitted).toBe(1);
        expect(page.calls).toEqual([]);
    });

    it("shows the form when nobody is signed in, or the answer cannot be used", async () => {
        const answers: Array<{ status: number; body: unknown } | { status: number; text: string }> = [
            { status: 204, body: null },
            { status: 401, body: { error: { code: "SESSION_REVOKED", message: "x" } } },
            { status: 404, text: "<html>" },
            // A server that could not load the user, a guest, an account with no address to show.
            { status: 200, body: { tokens: { accessToken: jwt({ uid: "ada" }) } } },
            session("guest", { user: { isAnonymous: true } }),
            session("ada", { user: { email: null } })
        ];
        for (const answer of answers) {
            const page = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, { probe: () => answer });
            await page.ready();
            expect([page.el("current").hidden, page.el("signin").hidden, page.el("email").required, page.el("allow").disabled])
                .toEqual([true, false, true, false]);
        }
    });

    it("does not offer the session a sign-out has yet to reach the server for", async () => {
        const offered = async (signedOut: string, sid: string) => {
            const page = mount(renderConsentPage(BASE), () => SIGNED_IN, new Map([["corabase_signed_out", signedOut]]),
                { probe: () => session("ada", { sid }) });
            await page.ready();
            return !page.el("current").hidden;
        };
        expect(await offered("s1", "s1")).toBe(false);
        expect(await offered("unknown", "s1")).toBe(false);
        // Signed in again since, from an app this storage does not reach.
        expect(await offered("s1", "s2")).toBe(true);
    });

    it("does not use a session signed out of after it was shown", async () => {
        const storage = new Map<string, string>();
        const page = mount(renderConsentPage(BASE), () => SIGNED_IN, storage, { probe: () => session("ada", { sid: "s1" }) });
        await page.ready();
        storage.set("corabase_signed_out", "s1");
        await page.submit();
        expect(page.el("consent").submitted).toBe(0);
        expect(page.el("signin").hidden).toBe(false);
        expect(page.el("error").textContent).toContain("Sign in below");
    });

    it("consents only as the account on the screen when the cookie has changed hands", async () => {
        // The access token shown is still good: it is ada's, whatever the cookie is now.
        let who = "ada";
        const held = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, { probe: () => session(who) });
        await held.ready();
        who = "bob";
        await held.submit();
        expect([held.el("current_email").textContent, uidOf(held.el("session_token").value)]).toEqual(["ada@example.com", "ada"]);

        // It has expired, and the cookie renews bob's: bob is shown, and asked.
        who = "ada";
        const expired = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, { probe: () => session(who, { expiresIn: 1000 }) });
        await expired.ready();
        who = "bob";
        await expired.submit();
        expect(expired.el("consent").submitted).toBe(0);
        expect(expired.el("current_email").textContent).toBe("bob@example.com");
        expect(expired.el("error").textContent).toMatch(/has changed/);
    });

    it("asks under the lock the SDK refreshes under, and without it when it cannot be had", async () => {
        const names: string[] = [];
        const offered = async (locks: ConsentPageOptions["locks"]) => {
            const page = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, { probe: () => session("ada"), locks });
            await page.ready();
            return [page.probes.length, page.el("current_email").textContent];
        };
        expect(await offered({ request: async (name, _options, work) => { names.push(name); return work(); } })).toEqual([1, "ada@example.com"]);
        expect(names).toEqual(["corabase-auth-refresh"]);
        expect(await offered({ request: async () => { throw new DOMException("Aborted", "AbortError"); } })).toEqual([1, "ada@example.com"]);
    });

    it("drops a slow answer rather than take the form from someone typing", async () => {
        jest.useFakeTimers();
        try {
            let answer = () => {};
            const page = mount(renderConsentPage(BASE), () => SIGNED_IN, undefined, {
                probe: () => session("ada"), probeHeld: new Promise(resolve => { answer = () => resolve(undefined); })
            });
            await jest.advanceTimersByTimeAsync(8000);
            expect(page.el("signin").hidden).toBe(false);
            answer();
            await jest.advanceTimersByTimeAsync(10);
            expect([page.el("signin").hidden, page.el("current").hidden]).toEqual([false, true]);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("consent page: the browser may follow the decision home", () => {
    // Allow posts to this origin, which answers 302 to the client's redirect
    // URI, and Chrome holds that redirect to the page's form-action. With
    // 'self' alone the code was issued and the browser stayed on the page:
    // nobody could connect claude.ai, or anything else on another origin.
    const formAction = (headers: Record<string, string>) =>
        /form-action ([^;]+)/.exec(headers["Content-Security-Policy"])?.[1];

    it("names the redirect URI's origin beside 'self'", () => {
        expect(formAction(consentPageHeaders("n", "https://claude.ai/api/mcp/auth_callback")))
            .toBe("'self' https://claude.ai");
        expect(formAction(consentPageHeaders("n", "http://127.0.0.1:3118/callback")))
            .toBe("'self' http://127.0.0.1:3118");
    });

    it("names a private-use scheme by its scheme, and nothing for what does not parse", () => {
        expect(formActionSource("cursor://anysphere.cursor-mcp/oauth/callback")).toBe("cursor:");
        expect(formActionSource("not a url")).toBeUndefined();
        expect(formAction(consentPageHeaders("n"))).toBe("'self'");
    });
});
