/**
 * One caller is one bucket, however its address is written.
 *
 * The limiters keyed by the address as a string. An IPv6 customer is handed a
 * /64 and can send from any of its 2^64 addresses; some proxies append
 * `1.2.3.4:<port>` to `X-Forwarded-For`, a new port per connection; and a
 * dual-stack socket reports `::ffff:1.2.3.4` for the caller a proxy calls
 * `1.2.3.4`. Each spelling was a fresh allowance, so the login limit counted
 * to one. Every door that counts by address is driven here, because they all
 * have to agree.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import type { BackendServices } from "../src/backend/services";
import { rateLimitAddress } from "../src/auth/rate-limit-address";
import {
    apiKeyKeyGenerator, createAuthLimiters, createDataRateLimitCheck, createDataRateLimiter, createRateLimiter, clientAddressReader, requestClientAddress
} from "../src/auth/rate-limiter";
import { MemoryRateLimitStore } from "../src/auth/rate-limit-store";
import { defaultJwtService } from "../src/auth/jwt";
import { processAccessControl } from "../src/auth/access";
import { checkRateLimit, clientAddress, rateLimit } from "../src/functions/rate-limit";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

describe("rateLimitAddress", () => {
    it.each([
        ["1.2.3.4", "1.2.3.4"],
        [" 1.2.3.4 ", "1.2.3.4"],
        ["1.2.3.4:51312", "1.2.3.4"],
        ["::ffff:1.2.3.4", "1.2.3.4"],
        ["::FFFF:1.2.3.4", "1.2.3.4"],
        ["::ffff:102:304", "1.2.3.4"],
        ["0:0:0:0:0:ffff:0102:0304", "1.2.3.4"],
        ["[::ffff:1.2.3.4]:443", "1.2.3.4"],
        ["::ffff:1.2.3.4:51312", "1.2.3.4"],
        // Every IPv4 caller behind a NAT64 gateway is in this one /64.
        ["64:ff9b::1.2.3.4", "1.2.3.4"],
        ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
        ["2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"],
        ["2001:0db8:0001:0002::1", "2001:db8:1:2::/64"],
        ["[2001:db8:1:2::1]:443", "2001:db8:1:2::/64"],
        ["[2001:db8:1:2::1]", "2001:db8:1:2::/64"],
        ["2001:db8:1:2:3:4:5:6:51312", "2001:db8:1:2::/64"],
        ["2001:db8::1", "2001:db8::/64"],
        ["fe80::1%eth0", "fe80::/64"],
        ["fe80::1%en1", "fe80::/64"],
        ["::1", "::/64"]
    ])("%s counts as %s", (spelling, key) => {
        expect(rateLimitAddress(spelling)).toBe(key);
    });

    it("keeps neighbouring networks apart", () => {
        expect(rateLimitAddress("2001:db8:1:2::1")).not.toBe(rateLimitAddress("2001:db8:1:3::1"));
        expect(rateLimitAddress("1.2.3.4")).not.toBe(rateLimitAddress("1.2.3.5"));
    });

    it("puts everything that is not an address in one bucket", () => {
        for (const junk of ["", "unknown", "_hidden", "1.2.3", "1.2.3.4.5", "999.1.1.1", "[::1", "a:b", "1.2.3.4:port", "::1::2"]) {
            expect([junk, rateLimitAddress(junk)]).toEqual([junk, "unknown"]);
        }
    });
});

/** Every door that counts by address: whether one hit from `address`, behind one proxy, was let in. */
type Door = (address: string) => Promise<boolean>;

const LIMIT = 5;

function requestTo(handler: (app: Hono<HonoEnv>) => void): Door {
    const app = new Hono<HonoEnv>();
    handler(app);
    return async (address) =>
        (await app.request("/", { method: "POST", headers: { "x-forwarded-for": address } })).status === 200;
}

/** A backend's services whose client address is the raw, unnormalised one the proxy wrote. */
function services(): BackendServices {
    return {
        jwt: defaultJwtService(),
        access: processAccessControl,
        authLimiters: createAuthLimiters(),
        rateLimitStore: new MemoryRateLimitStore(),
        clientAddress: clientAddressReader(),
        tables: () => []
    };
}

const doors: Record<string, () => Door> = {
    "createRateLimiter": () => requestTo(app => app.post("/", createRateLimiter({ limit: LIMIT }), c => c.text("ok"))),
    "an auth limiter": () => requestTo(app =>
        app.post("/", createAuthLimiters().named({ name: "t", limit: LIMIT }), c => c.text("ok"))),
    "the recipient-email limiter, for a body with no address": () => requestTo(app =>
        app.post("/", createAuthLimiters().recipientEmail, c => c.text("ok"))),
    "the verification-email limiter, with nobody signed in": () => requestTo(app =>
        app.post("/", createAuthLimiters().verificationEmail, c => c.text("ok"))),
    "apiKeyKeyGenerator, with no key": () => requestTo(app =>
        app.post("/", createRateLimiter({ limit: LIMIT, keyGenerator: apiKeyKeyGenerator }), c => c.text("ok"))),
    "the data limiter": () => requestTo(app => app.post("/", createDataRateLimiter({ anonymous: LIMIT }), c => c.text("ok"))),
    "the realtime socket": () => {
        const check = createDataRateLimitCheck({ anonymous: LIMIT });
        return async (address) => (await check({
            header: name => name === "x-forwarded-for" ? address : undefined,
            socketAddress: "10.0.0.1"
        }))?.allowed === true;
    },
    "a function's rateLimit": () => requestTo(app => {
        const svc = services();
        app.use("/", async (c, next) => { c.set("services", svc); await next(); });
        app.post("/", rateLimit({ name: "t", limit: LIMIT, windowMs: 60_000 }), c => c.text("ok"));
    }),
    "a function's checkRateLimit": () => requestTo(app => {
        const svc = services();
        app.use("/", async (c, next) => { c.set("services", svc); await next(); });
        app.post("/", async c => {
            const { allowed } = await checkRateLimit(c, { name: "t", limit: LIMIT, windowMs: 60_000 });
            return c.text("", allowed ? 200 : 429);
        });
    })
};

describe.each(Object.entries(doors))("%s", (_name, open) => {
    const saved = process.env.TRUSTED_PROXY_HOPS;
    beforeEach(() => { process.env.TRUSTED_PROXY_HOPS = "1"; });
    afterEach(() => {
        if (saved === undefined) delete process.env.TRUSTED_PROXY_HOPS;
        else process.env.TRUSTED_PROXY_HOPS = saved;
    });

    const letIn = async (address: (i: number) => string): Promise<number> => {
        const door = open();
        let allowed = 0;
        for (let i = 0; i < 20; i++) if (await door(address(i))) allowed++;
        return allowed;
    };

    it.each<[string, (i: number) => string]>([
        ["one address", () => "9.9.9.9"],
        ["a new port each time", i => `9.9.9.9:${2000 + i}`],
        ["addresses rotated within one IPv6 /64", i => `2001:db8:1:2::${(i + 1).toString(16)}`],
        ["the same address, IPv4 and IPv4-mapped", i => i % 2 ? "::ffff:9.9.9.9" : "9.9.9.9"],
        ["a different unparsable value each time", i => `_hidden${i}`]
    ])("counts %s as one caller", async (_spelling, address) => {
        expect(await letIn(address)).toBe(LIMIT);
    });

    it("still tells different callers apart", async () => {
        expect(await letIn(i => `9.9.9.${i}`)).toBe(20);
        expect(await letIn(i => `2001:db8:1:${i}::1`)).toBe(20);
    });
});

it("leaves the address a session or a log shows as the proxy wrote it", async () => {
    const saved = process.env.TRUSTED_PROXY_HOPS;
    process.env.TRUSTED_PROXY_HOPS = "1";
    try {
        const app = new Hono<HonoEnv>();
        const svc = services();
        app.use("/", async (c, next) => { c.set("services", svc); await next(); });
        app.get("/", c => c.json([requestClientAddress(c), clientAddress(c)]));
        for (const shown of ["2001:DB8:1:2::1", "9.9.9.9:2000", "::ffff:9.9.9.9"]) {
            const res = await app.request("/", { headers: { "x-forwarded-for": shown } });
            expect(await res.json()).toEqual([shown, shown]);
        }
    } finally {
        if (saved === undefined) delete process.env.TRUSTED_PROXY_HOPS;
        else process.env.TRUSTED_PROXY_HOPS = saved;
    }
});
