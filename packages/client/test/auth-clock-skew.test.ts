import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createMemoryStorage } from "../src/auth";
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
function server(options: { timed?: boolean } = {}) {
    const paths: string[] = [];
    let minted = 0;
    const tokens = () => {
        minted++;
        const iat = Math.floor(realNow() / 1000);
        return {
            accessToken: jwt({ uid: "u1", sid: "s1", n: minted, ...(options.timed === false ? {} : { iat, exp: iat + 3600 }) }),
            refreshToken: `R${minted}`,
            accessTokenExpiresAt: realNow() + HOUR
        };
    };
    const user = { uid: "u1", email: "a@example.com" };
    const fetch = async (input: string | URL | Request): Promise<Response> => {
        const path = new URL(String(input)).pathname;
        paths.push(path);
        const body = path.endsWith("/auth/login") || path.endsWith("/auth/refresh")
            ? { tokens: tokens(), user }
            : { data: [], meta: { total: 0, limit: 20, offset: 0, hasMore: false } };
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return { fetch, refreshes: () => paths.filter(path => path.endsWith("/auth/refresh")).length };
}

function clientOf(fetch: (input: string | URL | Request) => Promise<Response>) {
    return createCorabaseClient({
        baseUrl: "http://api.test",
        fetch,
        realtime: false,
        auth: { storage: createMemoryStorage(), authFlowMode: "json" }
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
