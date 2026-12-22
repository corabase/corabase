/**
 * Whether a stranger can keep somebody from signing in, or from resetting a
 * password, by email.
 *
 * Mail to an address was counted by the address alone, five in fifteen
 * minutes, and so were guesses at an emailed code. Both counts were anybody's
 * to spend: five requests naming a victim, repeated every quarter of an hour,
 * and the victim's own request was refused for as long as it went on.
 *
 * The backend here is behind one declared proxy, so a test says who is asking.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import type { RateLimitStore } from "../src/auth/rate-limit-store";
import { MemoryRateLimitStore } from "../src/auth/rate-limit-store";
import type { BuiltinAuthAdapterConfig } from "../src/auth/builtin-auth-adapter";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const savedHops = process.env.TRUSTED_PROXY_HOPS;
beforeAll(() => configureJwt({ secret: "mail-denial-secret-at-least-32-characters-long", accessExpiresIn: "1h" }));
beforeEach(() => { process.env.TRUSTED_PROXY_HOPS = "1"; });
afterAll(() => {
    if (savedHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
    else process.env.TRUSTED_PROXY_HOPS = savedHops;
});

const VICTIM = "victim@corp.com";
const HOME = "203.0.113.7";
const STRANGER = "198.51.100.1";
/** As many as one sender gets, and as many as an address gets from everybody. */
const PER_SENDER = 5;
const PER_ADDRESS = 20;

async function world(overrides: Partial<BuiltinAuthAdapterConfig> = {}) {
    const w = await identityWorld({
        limiters: createAuthLimiters(),
        enableMagicLink: true,
        enableEmailOtp: true,
        requireEmailVerification: true,
        ...overrides
    });
    w.store.seedUser(VICTIM, []);
    const from = async (sender: string, path: string, body: Record<string, unknown>) => {
        const res = await w.app.request(path, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Forwarded-For": sender },
            body: JSON.stringify(body)
        });
        return { status: res.status, headers: res.headers, text: await res.text() };
    };
    return { ...w, from };
}

const doors: Array<[string, string, Record<string, unknown>, number]> = [
    ["a password reset", "/auth/forgot-password", {}, 200],
    ["a sign-in link", "/auth/magic-link", {}, 200],
    ["a sign-in code", "/auth/otp", {}, 200],
    ["a confirm-first registration", "/auth/register", { password: "Passw0rd-Person" }, 200],
    ["a guess at a sign-in code", "/auth/otp/verify", { code: "000000" }, 400]
];

describe.each(doors)("%s", (_name, path, extra, answered) => {
    const ask = (w: Awaited<ReturnType<typeof world>>, sender: string, email = VICTIM) => w.from(sender, path, { email, ...extra });

    it("is still there for its owner after a stranger used up all they could", async () => {
        const w = await world();
        const strangers = await Promise.all(Array.from({ length: 12 }, () => ask(w, STRANGER)));
        expect(strangers.filter(res => res.status === answered)).toHaveLength(PER_SENDER);
        expect(strangers.filter(res => res.status === 429)).toHaveLength(12 - PER_SENDER);

        expect((await ask(w, HOME)).status).toBe(answered);
    });

    it("counts everybody on one IPv6 network as one sender", async () => {
        const w = await world();
        const statuses = (await Promise.all(Array.from({ length: 12 }, (_, i) => ask(w, `2001:db8:1:2:${i + 1}::${i + 1}`)))).map(res => res.status);
        expect(statuses.filter(status => status === answered)).toHaveLength(PER_SENDER);
        expect((await ask(w, "2001:db8:1:3::1")).status).toBe(answered);
    });

    it("is bounded for one address, however many senders ask, and only for that address", async () => {
        const w = await world();
        const statuses = (await Promise.all(Array.from({ length: PER_ADDRESS + 10 }, (_, i) => ask(w, `198.51.100.${i + 1}`)))).map(res => res.status);
        expect(statuses.filter(status => status === answered)).toHaveLength(PER_ADDRESS);
        expect(statuses.filter(status => status === 429)).toHaveLength(10);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(w.mails.filter(mail => mail.to === VICTIM).length).toBeLessThanOrEqual(PER_ADDRESS);

        expect((await ask(w, "198.51.100.200", "someone.else@corp.com")).status).toBe(answered);
    });

    it("is refused in the same words, at the same count, for an address with no account", async () => {
        const w = await world();
        const seen = [];
        for (const email of [VICTIM, "nobody@corp.com"]) {
            const answers = await Promise.all(Array.from({ length: PER_SENDER + 1 }, () => ask(w, STRANGER, email)));
            const over = await Promise.all(Array.from({ length: PER_ADDRESS }, (_, i) => ask(w, `192.0.2.${i + 1}`, email)));
            seen.push([...answers, ...over].map(({ status, headers, text }) =>
                [status, status === 429 ? text : "", headers.get("x-ratelimit-limit"), headers.get("x-ratelimit-remaining")]));
        }
        expect(seen[1]).toEqual(seen[0]);
        expect(seen[0].filter(([status]) => status === 429)).toHaveLength(1 + 5);
    });

    it("tells a sender what they have left, not that others have been asking", async () => {
        const w = await world();
        for (let i = 1; i <= 3; i++) await ask(w, `198.51.100.${i}`);
        const { headers } = await ask(w, HOME);
        expect([headers.get("x-ratelimit-limit"), headers.get("x-ratelimit-remaining")]).toEqual([String(PER_SENDER), String(PER_SENDER - 1)]);
    });
});

describe("behind a proxy nobody declared, where everybody has one address", () => {
    it.each(doors)("%s is limited for the address asked about, and for nobody else", async (_name, path, extra, answered) => {
        delete process.env.TRUSTED_PROXY_HOPS;
        const w = await world();
        const ask = (sender: string, email: string) => w.from(sender, path, { email, ...extra });
        for (let i = 0; i < PER_SENDER; i++) expect((await ask(STRANGER, VICTIM)).status).toBe(answered);
        // A header is anybody's to write, so it does not buy a second allowance.
        expect((await ask("198.51.100.99", VICTIM)).status).toBe(429);

        for (const email of ["a@corp.com", "b@corp.com", "c@corp.com"]) expect((await ask(HOME, email)).status).toBe(answered);
    });
});

describe("replicas that share a store", () => {
    it.each(doors)("%s is counted together, by sender and by address", async (_name, path, extra, answered) => {
        const counts = new MemoryRateLimitStore();
        const store: RateLimitStore = { hit: (key, windowMs, limit) => counts.hit(key, windowMs, limit) };
        const replicas = [await world({ limiters: createAuthLimiters(store) }), await world({ limiters: createAuthLimiters(store) })];
        const ask = (i: number, sender: string) => replicas[i % 2].from(sender, path, { email: VICTIM, ...extra });

        const one = [];
        for (let i = 0; i < PER_SENDER + 1; i++) one.push((await ask(i, STRANGER)).status);
        expect(one).toEqual([...Array<number>(PER_SENDER).fill(answered), 429]);
        const many = await Promise.all(Array.from({ length: PER_ADDRESS }, (_, i) => ask(i, `192.0.2.${i + 1}`)));
        expect(many.filter(res => res.status === answered)).toHaveLength(PER_ADDRESS - PER_SENDER);
    });
});

describe("with a captcha on the route", () => {
    it("a request that solved none costs the address nothing", async () => {
        const captcha = { enabled: true, verify: async ({ token }: { token: string }) => ({ success: token === "solved" }) };
        const w = await world({ captcha });
        for (let i = 1; i <= PER_ADDRESS + 5; i++) {
            expect((await w.from(`198.51.100.${i}`, "/auth/forgot-password", { email: VICTIM, captchaToken: "made up" })).status).toBe(400);
        }
        expect((await w.from(HOME, "/auth/forgot-password", { email: VICTIM, captchaToken: "solved" })).status).toBe(200);
    });
});
