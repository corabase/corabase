import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createMemoryStorage, type AuthStorage } from "../src/auth";
import { createCorabaseClient } from "../src/index";

/**
 * A device whose clock is wrong stays signed in at the usual cost.
 *
 * The server states when an access token ends on ITS clock, and the client
 * compared that with the device's. On a computer three hours ahead (a second
 * operating system that keeps local time in the hardware clock is enough) a
 * token good for an hour had always "expired": every request waited for a
 * refresh of its own first, whose answer had expired too. Ten reads were twenty
 * requests, half of them against `/auth/refresh`.
 */

const HOUR = 3_600_000;
const realNow = Date.now.bind(Date);

function jwt(claims: Record<string, unknown>): string {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${part({ alg: "HS256" })}.${part(claims)}.sig`;
}

/** A server with the right time, whose access tokens last an hour. */
function server(options: { timed?: boolean; renewable?: boolean } = {}) {
    const paths: string[] = [];
    const sent: { path: string; token: number | undefined }[] = [];
    let minted = 0;
    const tokens = () => {
        minted++;
        const iat = Math.floor(realNow() / 1000);
        return {
            accessToken: jwt({ uid: "u1", sid: "s1", n: minted, ...(options.timed === false ? {} : { iat, exp: iat + 3600 }) }),
            ...(options.renewable === false ? {} : { refreshToken: `R${minted}` }),
            accessTokenExpiresAt: realNow() + HOUR
        };
    };
    const user = { uid: "u1", email: "a@example.com" };
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const path = new URL(String(input)).pathname;
        paths.push(path);
        sent.push({ path, token: numberOf(new Headers(init?.headers).get("Authorization")) });
        const body = /\/auth\/(login|refresh|change-password)$/.test(path)
            ? { tokens: tokens(), user }
            : { data: [], meta: { total: 0, limit: 20, offset: 0, hasMore: false } };
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return { fetch, sent, refreshes: () => paths.filter(path => path.endsWith("/auth/refresh")).length };
}

/** Which of the server's tokens this is: the first it minted, the second… */
function numberOf(token: string | null): number | undefined {
    if (!token) return undefined;
    const claims: { n: number } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    return claims.n;
}

function clientOf(
    fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
    storage: AuthStorage = createMemoryStorage()
) {
    return createCorabaseClient({
        baseUrl: "http://api.test",
        fetch,
        realtime: false,
        auth: { storage, authFlowMode: "json" }
    });
}

/** Lets every pending answer land, a bounded number of times. */
async function settle(): Promise<void> {
    for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
}

describe("a device clock that is wrong", () => {
    let ahead = 0;
    beforeEach(() => { jest.spyOn(Date, "now").mockImplementation(() => realNow() + ahead); });
    afterEach(() => { ahead = 0; jest.restoreAllMocks(); });

    it.each([3, 24 * 40])("%i hours ahead: no refresh while the token is good", async (hours) => {
        ahead = hours * HOUR;
        const api = server();
        const client = clientOf(api.fetch);
        await client.auth.signInWithEmail("a@example.com", "pw");
        await settle();
        expect(api.refreshes()).toBe(0);
        for (let i = 0; i < 5; i++) await client.data.table("tasks").find();
        expect(api.refreshes()).toBe(0);
        client.close();
    });

    it("a refreshed token is dated on the device's clock too", async () => {
        ahead = 3 * HOUR;
        const api = server();
        const client = clientOf(api.fetch);
        await client.auth.signInWithEmail("a@example.com", "pw");
        await client.auth.refreshSession();
        for (let i = 0; i < 5; i++) await client.data.table("tasks").find();
        await settle();
        expect(api.refreshes()).toBe(1);
        client.close();
    });

    it("hours behind: the token is renewed when it ends, not hours after", async () => {
        ahead = -3 * HOUR;
        const api = server();
        const client = clientOf(api.fetch);
        const session = await client.auth.signInWithEmail("a@example.com", "pw").then(() => client.auth.getSession());
        const left = (session?.expiresAt ?? 0) - Date.now();
        expect(Math.round(left / HOUR)).toBe(1);
        client.close();
    });

    it("a right clock keeps the expiry the server stated", async () => {
        const stated: number[] = [];
        const api = server();
        const client = clientOf(async (input) => {
            const res = await api.fetch(input);
            const body: { tokens?: { accessTokenExpiresAt: number } } = await res.clone().json();
            if (body.tokens) stated.push(body.tokens.accessTokenExpiresAt);
            return res;
        });
        await client.auth.signInWithEmail("a@example.com", "pw");
        expect(client.auth.getSession()?.expiresAt).toBe(stated[0]);
        client.close();
    });

    it("a token that does not say how long it lasts keeps the stated expiry", async () => {
        ahead = -3 * HOUR;
        const api = server({ timed: false });
        const client = clientOf(api.fetch);
        await client.auth.signInWithEmail("a@example.com", "pw");
        const left = (client.auth.getSession()?.expiresAt ?? 0) - Date.now();
        expect(Math.round(left / HOUR)).toBe(4);
        client.close();
    });
});

/**
 * The clock is put right while a session dated on the wrong one is held. Its
 * expiry is then hours too late, and the requests that carry the token without
 * a retry behind them would send a dead one.
 */
describe("a device clock put right", () => {
    let ahead = 0;
    beforeEach(() => {
        ahead = 3 * HOUR;
        jest.spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
    });
    afterEach(() => { jest.restoreAllMocks(); });

    async function signedIn(options?: Parameters<typeof server>[0]) {
        const api = server(options);
        const storage = createMemoryStorage();
        const client = clientOf(api.fetch, storage);
        await client.auth.signInWithEmail("a@example.com", "pw");
        return { api, storage, client };
    }

    it("getAccessToken() renews once, then holds", async () => {
        const { api, client } = await signedIn();
        ahead = 0;
        expect(numberOf(await client.auth.getAccessToken())).toBe(2);
        expect(numberOf(await client.auth.getAccessToken())).toBe(2);
        expect(api.refreshes()).toBe(1);
        client.close();
    });

    it("changePassword() is sent with a renewed token", async () => {
        const { api, client } = await signedIn();
        ahead = 0;
        await client.auth.changePassword("old", "new");
        expect(api.sent.find(({ path }) => path.endsWith("/change-password"))?.token).toBe(2);
        client.close();
    });

    // Half an hour past the moment of sign-in as the wrong clock read it: by
    // the time of day alone the token is fresh.
    it.each([0, 3.5 * HOUR])("a reload renews the session (%i ms later)", async (later) => {
        const { api, storage, client } = await signedIn();
        client.close();
        ahead = later;
        const reloaded = clientOf(api.fetch, storage);
        expect(numberOf(await reloaded.auth.getAccessToken())).toBe(2);
        expect(reloaded.auth.restoreOutcome()).toBe("restored");
        reloaded.close();
    });

    it("a clock that stays wrong costs one renewal per load, not one per request", async () => {
        const { api, storage, client } = await signedIn();
        client.close();
        const reloaded = clientOf(api.fetch, storage);
        for (let i = 0; i < 5; i++) await reloaded.data.table("tasks").find();
        for (let i = 0; i < 5; i++) await reloaded.auth.getAccessToken();
        await settle();
        expect(api.refreshes()).toBe(1);
        reloaded.close();
    });

    it("a session that cannot be renewed is kept on a reload", async () => {
        const { api, storage, client } = await signedIn({ renewable: false });
        client.close();
        const reloaded = clientOf(api.fetch, storage);
        await reloaded.auth.isInitialized();
        expect(reloaded.auth.getSession()?.user.uid).toBe("u1");
        expect(api.refreshes()).toBe(0);
        reloaded.close();
    });

    it("a session stored with the server's expiry, as 0.44.0 did, is used as it is", async () => {
        ahead = 0;
        const { api, storage, client } = await signedIn();
        client.close();
        const reloaded = clientOf(api.fetch, storage);
        expect(numberOf(await reloaded.auth.getAccessToken())).toBe(1);
        expect(api.refreshes()).toBe(0);
        reloaded.close();
    });
});
