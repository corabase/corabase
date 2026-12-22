/**
 * With `cookieAuth`, a sign-in leaves its session in the browser that sent it.
 * A page of another site can make a visitor's browser send one, with the
 * credentials of its own account: a form post of `text/plain`, or a `no-cors`
 * fetch, neither of which asks the server first. The visitor was then signed
 * in as somebody else without noticing, and what they saved landed there.
 *
 * A browser asks first (a CORS preflight) for a JSON content type, so that is
 * what a request from another origin has to carry.
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { identityWorld, MEMBER_PASSWORD } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "forged-sign-in-secret-of-at-least-32-chars", accessExpiresIn: "1h" }));

const SHOP = "https://shop.example.test";

async function world(cookieAuth: object | undefined = {}) {
    const w = await identityWorld({ limiters: createAuthLimiters(), cookieAuth, allowAnonymous: true });
    const member = await w.member("mallory@corp.com");
    const { refreshToken } = await (await w.app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-corabase-auth-flow": "json" },
        body: JSON.stringify({ email: "mallory@corp.com", password: MEMBER_PASSWORD })
    })).json().then(body => body.tokens);
    const send = async (path: string, headers: Record<string, string>, body: unknown = { email: "mallory@corp.com", password: MEMBER_PASSWORD }) => {
        const res = await w.app.request(`${SHOP}${path}`, {
            method: "POST",
            headers: { host: "shop.example.test", ...headers },
            body: body === undefined ? undefined : new Blob([JSON.stringify(body)])
        });
        const text = await res.text();
        return { status: res.status, code: text ? JSON.parse(text).error?.code : undefined, session: res.headers.getSetCookie().some(cookie => /refresh[^=]*=[^;]/.test(cookie)) };
    };
    return { ...w, member, refreshToken, send };
}

const REFUSED = { status: 403, code: "CSRF_REFUSED", session: false };
const SIGNED_IN = { status: 200, session: true };

describe("a sign-in another site had the browser send", () => {
    it.each([
        ["a form post", { "content-type": "text/plain", origin: "https://other.test", "sec-fetch-site": "cross-site" }],
        ["a form post from a sibling host", { "content-type": "text/plain", origin: "https://evil.example.test", "sec-fetch-site": "same-site" }],
        ["a fetch of a body with no type", { origin: "https://evil.example.test", "sec-fetch-site": "same-site" }],
        ["a browser that does not say where from", { "content-type": "text/plain;charset=UTF-8", origin: "https://other.test" }],
        ["a page with no origin of its own", { "content-type": "text/plain", origin: "null" }]
    ])("is refused: %s", async (_name, headers) => {
        const w = await world();
        expect(await w.send("/auth/login", headers)).toEqual(REFUSED);
        expect(await w.send("/auth/register", headers, { email: "new@corp.com", password: MEMBER_PASSWORD })).toEqual(REFUSED);
        expect(await w.send("/auth/anonymous", headers, {})).toEqual(REFUSED);
        // Nor by handing over a refresh token, which a sign-in is as well.
        expect(await w.send("/auth/refresh", headers, { refreshToken: w.refreshToken })).toMatchObject({ status: 401, session: false });
    });

    it.each([
        ["JSON from another origin, which the browser asked about first", { "content-type": "application/json", origin: "https://app.other.test", "sec-fetch-site": "cross-site" }],
        ["the backend's own page, whatever type it says", { "content-type": "text/plain", origin: SHOP, "sec-fetch-site": "same-origin" }],
        ["its own page in an older browser", { "content-type": "text/plain", origin: SHOP }],
        ["a program that is no browser", { "content-type": "text/plain" }]
    ])("is not: %s", async (_name, headers) => {
        const w = await world();
        expect(await w.send("/auth/login", headers)).toMatchObject(SIGNED_IN);
        expect(await w.send("/auth/refresh", headers, { refreshToken: w.refreshToken })).toMatchObject(SIGNED_IN);
    });

    it("is not one without cookies to leave behind", async () => {
        const forged = { "content-type": "text/plain", origin: "https://other.test", "sec-fetch-site": "cross-site" };
        expect((await (await world(undefined)).send("/auth/login", { ...forged, "x-corabase-auth-flow": "json" })).status).toBe(200);
    });
});
