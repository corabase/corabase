import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { AuthStorage } from "../src/auth";
import { createCookieBrowser, deferred, flush } from "./support/cookie-browser";

/**
 * Signing out in cookie mode when `/auth/logout` cannot be answered. The
 * refresh cookie is HttpOnly, so only the server can take it away; left there,
 * it signed the user back in on the next load. The sign-out is remembered on
 * the device until the server has confirmed it.
 */

let b: ReturnType<typeof createCookieBrowser>;

beforeEach(() => { b = createCookieBrowser(); });
afterEach(() => {
    b.close();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/** Alice signs in, and out while `/auth/logout` fails; it answers again from here on. */
async function signedOutUnconfirmed(logout: "offline" | 503 = "offline") {
    const tab = await b.load();
    await tab.auth.signInWithEmail("alice@x.test", "p");
    const session = b.browser.jar!;
    b.browser.logout = logout;
    await tab.auth.signOut();
    b.browser.logout = "ok";
    b.browser.auth.length = 0;
    return { tab, isLive: () => b.browser.sessions.get(session)!.live };
}

describe("a sign-out the server did not confirm", () => {
    it.each(["offline", 503] as const)("signs out here at once (%s), and stays signed out on the next load", async (logout) => {
        const tab = await b.load();
        await tab.auth.signInWithEmail("alice@x.test", "p");
        const session = b.browser.jar!;
        const events: string[] = [];
        tab.auth.onAuthStateChange((event) => { events.push(event); });
        b.browser.logout = logout;

        await expect(tab.auth.signOut()).resolves.toBeUndefined();
        expect(events).toEqual(["SIGNED_OUT"]);
        expect(tab.auth.getSession()).toBeNull();

        b.browser.logout = "ok";
        const reloaded = await b.load();
        expect(reloaded.auth.getSession()).toBeNull();
        expect(reloaded.auth.restoreOutcome()).toBe("none");
        // And the server is told, so the session ends there as well.
        await flush();
        expect(b.browser.sessions.get(session)!.live).toBe(false);
        expect(b.browser.jar).toBeNull();
    });

    it("is confirmed once: the load after that only asks who is signed in", async () => {
        await signedOutUnconfirmed();
        await b.load();
        await flush();
        b.browser.auth.length = 0;

        await b.load();
        await flush();

        expect(b.browser.auth).toEqual(["refresh"]);
    });

    it("names the session to the server by its access token, where another tab may have renewed the cookie", async () => {
        const { tab } = await signedOutUnconfirmed();
        const session = b.browser.jar;
        const bearers: (string | null)[] = [];
        const fetchFn: typeof fetch = async (input, init) => {
            if (String(input).endsWith("/auth/logout")) bearers.push(new Headers(init?.headers).get("Authorization"));
            return b.fetchFn(input, init);
        };
        expect(tab.auth.getSession()).toBeNull();
        await b.load({ fetch: fetchFn });
        await flush();

        expect(bearers).toHaveLength(1);
        const claims: { sid?: string } = JSON.parse(Buffer.from(bearers[0]?.split(".")[1] ?? "e30", "base64url").toString());
        expect(claims.sid).toBe(session);
    });

    it("holds across a load that is offline too", async () => {
        const { isLive } = await signedOutUnconfirmed();
        b.browser.online = false;
        const offline = await b.load();
        expect(offline.auth.getSession()).toBeNull();
        expect(offline.auth.restoreOutcome()).toBe("none");

        b.browser.online = true;
        expect((await b.load()).auth.getSession()).toBeNull();
        await flush();
        expect(isLive()).toBe(false);
    });

    it("holds when the page is closed before /logout was answered", async () => {
        const tab = await b.load();
        await tab.auth.signInWithEmail("alice@x.test", "p");
        b.browser.gates.set("/auth/logout", new Promise(() => undefined));
        void tab.auth.signOut();
        await flush();

        b.browser.gates.clear();
        expect((await b.load()).auth.getSession()).toBeNull();
    });

    it("holds when the access token does not name its session", async () => {
        b.browser.tokensNameSession = false;
        const { isLive } = await signedOutUnconfirmed();
        expect((await b.load()).auth.getSession()).toBeNull();
        await flush();
        expect(isLive()).toBe(false);
    });

    it("is not undone by a refresh asked for without a session", async () => {
        const { tab } = await signedOutUnconfirmed();
        await expect(tab.auth.refreshSession()).rejects.toMatchObject({ status: 401, code: "NO_SESSION" });
        expect(tab.auth.getSession()).toBeNull();
    });

    it("signs out another tab holding the same session when it next refreshes", async () => {
        const other = await b.load();
        await other.auth.signInWithEmail("alice@x.test", "p");
        const tab = await b.load();
        b.browser.logout = "offline";
        await tab.auth.signOut();
        b.browser.logout = "ok";
        const now = Date.now();
        jest.spyOn(Date, "now").mockReturnValue(now + 2 * 3_600_000);

        expect(await other.auth.getAccessToken()).toBeNull();
        expect(other.auth.getSession()).toBeNull();
    });

    it("leaves nothing behind when the server's session had already ended", async () => {
        await signedOutUnconfirmed();
        b.browser.sessions.get(b.browser.jar!)!.live = false;
        expect((await b.load()).auth.restoreOutcome()).toBe("none");
        await flush();

        // A sign-in this page never saw is restored as usual.
        b.begin("bob");
        expect((await b.load()).auth.getSession()?.user.uid).toBe("bob");
    });

    it("leaves nothing behind when the cookie is gone", async () => {
        await signedOutUnconfirmed();
        b.browser.jar = null;
        await b.load();
        await flush();
        expect(b.browser.auth).toEqual(["refresh"]);

        b.begin("bob");
        expect((await b.load()).auth.getSession()?.user.uid).toBe("bob");
    });
});

describe("a sign-in after a sign-out the server did not confirm", () => {
    it.each(["the same tab", "another tab"])("in %s is restored on the next load", async (where) => {
        const { tab } = await signedOutUnconfirmed();
        const signingIn = where === "the same tab" ? tab : await b.load();
        await flush();
        await signingIn.auth.signInWithEmail("bob@x.test", "p");

        expect((await b.load()).auth.getSession()?.user.uid).toBe("bob");
        await flush();
        expect(b.browser.sessions.get(b.browser.jar!)).toEqual({ uid: "bob", live: true });
    });

    it("is not cut short by a sign-out still failing in another tab", async () => {
        const tab = await b.load();
        await tab.auth.signInWithEmail("alice@x.test", "p");
        const slow = deferred();
        b.browser.gates.set("/auth/logout", slow.promise);
        const out = tab.auth.signOut();
        await flush();
        // Only that one request hangs.
        b.browser.gates.clear();
        const other = await b.load();
        await other.auth.signInWithEmail("bob@x.test", "p");
        b.browser.logout = "offline";
        slow.resolve();
        await out;

        b.browser.logout = "ok";
        expect((await b.load()).auth.getSession()?.user.uid).toBe("bob");
    });

    it("made by a sibling app on a shared cookie domain is restored, not ended", async () => {
        await signedOutUnconfirmed();
        // Another origin's sign-in: this one's storage is out of its reach.
        b.begin("alice");

        const page = await b.load();
        await flush();

        expect(page.auth.getSession()?.user.uid).toBe("alice");
        expect(b.browser.auth).toEqual(["refresh"]);
    });

    it("on the page an OAuth provider returned to waits for the old session to be ended first", async () => {
        const { isLive } = await signedOutUnconfirmed();
        const answers = deferred();
        b.browser.gates.set("/auth/logout", answers.promise);

        const page = b.open();
        const signIn = page.auth.signInWithEmail("bob@x.test", "p");
        await flush();
        expect(b.browser.auth).toEqual(["refresh", "logout"]);
        answers.resolve();
        await signIn;

        expect(b.browser.auth).toEqual(["refresh", "logout", "login"]);
        expect(isLive()).toBe(false);
        expect(page.auth.getSession()?.user.uid).toBe("bob");
        expect((await b.load()).auth.getSession()?.user.uid).toBe("bob");
    });

    it.each(["/auth/logout", "/auth/refresh"])("does not wait for ever on a %s that never answers", async (path) => {
        await signedOutUnconfirmed();
        jest.useFakeTimers();
        b.browser.gates.set(path, new Promise(() => undefined));

        const page = b.open();
        let signedIn = false;
        void page.auth.signInWithEmail("bob@x.test", "p").then(() => { signedIn = true; });
        await jest.advanceTimersByTimeAsync(6_000);

        expect(signedIn).toBe(true);
    });
});

it("signs out as before when storage cannot be used", async () => {
    const refuse = () => { throw new Error("storage is disabled"); };
    const storage: AuthStorage = { getItem: refuse, setItem: refuse, removeItem: refuse };
    const tab = await b.load({ auth: { storage } });
    await tab.auth.signInWithEmail("alice@x.test", "p");
    b.browser.logout = "offline";

    await expect(tab.auth.signOut()).resolves.toBeUndefined();
    expect(tab.auth.getSession()).toBeNull();
});

it("a confirmed sign-out leaves nothing in storage, nor does one in json mode", async () => {
    const written: string[] = [];
    const inner = b.browser.storage;
    const held = new Map<string, string>();
    b.browser.storage = {
        getItem: (key) => held.get(key) ?? inner.getItem(key),
        setItem: (key, value) => { written.push(key); held.set(key, value); },
        removeItem: (key) => { held.delete(key); }
    };
    const tab = await b.load();
    await tab.auth.signInWithEmail("alice@x.test", "p");
    await tab.auth.signOut();
    expect([...held.keys()]).toEqual([]);

    written.length = 0;
    const json = await b.load({ auth: { authFlowMode: "json" } });
    await json.auth.signInWithEmail("alice@x.test", "p");
    b.browser.logout = "offline";
    await json.auth.signOut();
    expect(new Set(written)).toEqual(new Set(["corabase_auth"]));
    expect([...held.keys()]).toEqual([]);
});
