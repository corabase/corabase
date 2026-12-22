import { expect, it } from "@jest/globals";

import { createAuth, createMemoryStorage } from "./auth";
import { CorabaseApiError, createTransport } from "./transport";

/**
 * An answer belongs to the account that asked. Each of these is a request made
 * as one account that lands after another has signed in.
 */

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const session = (uid: string) => ({
    tokens: { accessToken: `tok-${uid}`, refreshToken: `r-${uid}`, accessTokenExpiresAt: Date.now() + 3_600_000 },
    user: { uid, email: `${uid}@example.com` }
});

function authFor(respond: (url: string, init?: RequestInit) => Promise<Response>) {
    const fetch: typeof globalThis.fetch = (input, init) => respond(String(input), init);
    const transport = createTransport({ baseUrl: "http://h", fetch, anonymous: true });
    return { transport, auth: createAuth(transport, { storage: createMemoryStorage(), autoRefresh: false }) };
}

/** Signs in whoever the login body names, and holds `path` until released. */
function heldAt(path: string, answer: () => Response) {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    let reached = (): void => undefined;
    const arrived = new Promise<void>(resolve => { reached = resolve; });
    const { auth } = authFor(async (url, init) => {
        if (url.endsWith(path)) {
            reached();
            await held;
            return answer();
        }
        return json(session(JSON.parse(String(init?.body)).email));
    });
    return { auth, release, arrived };
}

it("a slow sign-out does not end the sign-in that followed it", async () => {
    const { auth, release, arrived } = heldAt("/logout", () => json({}));
    await auth.signInWithEmail("a", "p");
    const out = auth.signOut();
    await arrived;
    await auth.signInWithEmail("b", "p");
    release();
    await out;
    expect(auth.getSession()?.user.uid).toBe("b");
});

it("two sign-outs at once still end the session", async () => {
    const { auth, release } = heldAt("/logout", () => json({}));
    await auth.signInWithEmail("a", "p");
    const both = [auth.signOut(), auth.signOut()];
    release();
    await Promise.all(both);
    expect(auth.getSession()).toBeNull();
});

it.each([
    ["updateUser", "/me", () => json({ user: { uid: "a", displayName: "A" } })],
    ["changeEmail", "/change-email", () => json({ success: true, pendingEmail: "new@example.com", expiresAt: "" })],
    ["revokeAllSessions", "/sessions", () => json({ success: true })]
] as const)("%s answered after an account switch leaves the new account alone", async (method, path, answer) => {
    const { auth, release, arrived } = heldAt(path, answer);
    await auth.signInWithEmail("a", "p");
    const call = method === "updateUser" ? auth.updateUser({ displayName: "A" })
        : method === "changeEmail" ? auth.changeEmail("new@example.com") : auth.revokeAllSessions();
    await arrived;
    await auth.signInWithEmail("b", "p");
    const before = auth.getSession();
    release();
    await call;
    expect(auth.getSession()).toEqual(before);
});

const reissues = [
    ["changePassword", "/change-password", auth => auth.changePassword("p", "q")],
    ["linkProvider", "/link/google", auth => auth.linkProvider("google", { idToken: "t" })],
    ["linkAnonymous", "/anonymous/link", auth => auth.linkAnonymous("a", "p")],
    ["verifyEmail", "/verify-email", auth => auth.verifyEmail("t", { password: "p" })]
] satisfies [string, string, (auth: ReturnType<typeof createAuth>) => Promise<unknown>][];

const reissued = () => json({ success: true, ...session("a"), tokens: { ...session("a").tokens, accessToken: "tok-a2" } });

it.each(reissues)("%s adopts the session it is answered with", async (_name, path, call) => {
    const { auth, release } = heldAt(path, reissued);
    await auth.signInWithEmail("a", "p");
    release();
    await call(auth);
    expect(auth.getSession()?.accessToken).toBe("tok-a2");
});

it.each(reissues)("%s answered after an account switch does not replace the new account", async (_name, path, call) => {
    const { auth, release, arrived } = heldAt(path, reissued);
    await auth.signInWithEmail("a", "p");
    const late = call(auth);
    await arrived;
    await auth.signInWithEmail("b", "p");
    release();
    await late;
    expect(auth.getSession()).toMatchObject({ accessToken: "tok-b", user: { uid: "b" } });
});

it.each(reissues)("%s answered while /logout is out does not cancel the sign-out", async (_name, path, call) => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { auth } = authFor(async (url, init) => {
        if (url.endsWith("/logout")) {
            await held;
            return json({});
        }
        if (url.endsWith(path)) {
            await new Promise(resolve => setTimeout(resolve, 5));
            return reissued();
        }
        return json(session(JSON.parse(String(init?.body)).email));
    });
    await auth.signInWithEmail("a", "p");
    const late = call(auth);
    const out = auth.signOut();
    await late;
    release();
    await out;
    expect(auth.getSession()).toBeNull();
});

const refusal = async (promise: Promise<unknown>): Promise<CorabaseApiError> => {
    const error: unknown = await promise.then(() => undefined, (e: unknown) => e);
    if (!(error instanceof CorabaseApiError)) throw new Error(`expected a CorabaseApiError, got ${String(error)}`);
    return error;
};

it.each([
    ["a rate limit", () => json({ error: { message: "slow down", code: "RATE_LIMITED", requestId: "rq1" } }, 429, { "Retry-After": "30" })],
    ["a proxy's 502", () => new Response("<html>bad gateway", { status: 502, headers: { "X-Request-ID": "rq2" } })]
])("%s on sign-in carries what the same answer to a read carries", async (_name, respond) => {
    const { auth, transport } = authFor(async () => respond());
    const read = await refusal(transport.request("/data/x"));
    const login = await refusal(auth.signInWithEmail("a", "p"));
    const facts = (e: CorabaseApiError) => ({ status: e.status, code: e.code, retry: e.retryAfterSeconds, requestId: e.requestId });
    expect(facts(login)).toEqual(facts(read));
});

it("a 200 of HTML on sign-in says the API was not reached", async () => {
    const { auth } = authFor(async () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    expect((await refusal(auth.signInWithEmail("a", "p"))).code).toBe("INVALID_JSON_RESPONSE");
    expect(auth.getSession()).toBeNull();
});

it("a body cut off mid-way is a network failure, not an empty answer", async () => {
    const { transport } = authFor(async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode("{\"data\":[{\"id\":1},")); },
        pull(controller) { controller.error(new TypeError("terminated")); }
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    expect(await refusal(transport.request("/data/x"))).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
});
