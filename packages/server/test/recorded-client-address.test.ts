/**
 * The address a backend writes down is the person's, by the same proxy rule
 * its limiters count by.
 *
 * `rateLimit.trustedProxyHops` said how many proxies are in front and only the
 * limiters listened: a session row and a device sign-in recorded the proxy, so
 * the sessions list showed one address for everybody and the approval screen
 * named the load balancer as the device asking to come in.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { initializeCorabaseBackend, type CorabaseBackendConfig } from "../src/init";
import { MemoryAuthStore } from "./helpers/memory-auth-store";
import { fakeBootstrapper, fakeDataDriver, idleServer } from "./helpers/server-b-fakes";

jest.mock("../src/utils/logger", () => ({
    ...jest.requireActual<Record<string, unknown>>("../src/utils/logger"),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const PROXY = "10.0.0.9";
const PERSON = "2001:DB8:1:2::7";
/** The caller wrote the first entry; the proxy appended the second. */
const FORWARDED = `6.6.6.6, ${PERSON}`;

const savedHops = process.env.TRUSTED_PROXY_HOPS;
const stops: (() => Promise<unknown>)[] = [];
beforeEach(() => { delete process.env.TRUSTED_PROXY_HOPS; });
afterEach(async () => {
    if (savedHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
    else process.env.TRUSTED_PROXY_HOPS = savedHops;
    await Promise.all(stops.splice(0).map(stop => stop()));
});

/** What one registration and one device sign-in, sent through the proxy, left on record. */
async function recorded(rateLimit?: CorabaseBackendConfig["rateLimit"]): Promise<{ session: unknown; device: unknown }> {
    const store = new MemoryAuthStore();
    const inserts: unknown[][] = [];
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: idleServer(),
        cronPersistence: false,
        bootstrappers: [fakeBootstrapper({
            driver: fakeDataDriver({
                admin: {
                    executeSql: async (sql: string, options?: { params?: unknown[] }) => {
                        if (/INSERT INTO \S*device/i.test(sql)) inserts.push(options?.params ?? []);
                        return [{ present: "t", ok: 1 }];
                    }
                }
            })
        }, { async initializeAuth() { return { userService: {}, authRepository: store.repo() }; } })],
        auth: {
            jwtSecret: "recorded-client-address-secret-0123456789",
            allowRegistration: true,
            deviceLogin: { verificationUrl: "https://app.example.com/device" }
        },
        rateLimit
    });
    stops.push(() => backend.shutdown(100));

    const post = (path: string, body: unknown) => app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": FORWARDED, "x-real-ip": "6.6.6.6" },
        body: JSON.stringify(body)
    }, { incoming: { socket: { remoteAddress: PROXY, remotePort: 1, remoteFamily: "IPv4" } } });
    expect((await post("/api/auth/register", { email: "a@corp.com", password: "Password-12345" })).status).toBeLessThan(300);
    await post("/api/auth/device", { clientName: "cli" });

    const known = [PROXY, PERSON, "6.6.6.6"];
    return { session: store.refreshTokens[0]?.ipAddress, device: inserts[0]?.find(param => known.includes(String(param))) };
}

describe("the address on a session row and on a device sign-in", () => {
    it("is the person's when only rateLimit.trustedProxyHops declares the proxy, as the proxy wrote it", async () => {
        expect(await recorded({ trustedProxyHops: 1 })).toEqual({ session: PERSON, device: PERSON });
    });

    it("is the person's with the data limits switched off", async () => {
        expect(await recorded({ enabled: false, trustedProxyHops: 1 })).toEqual({ session: PERSON, device: PERSON });
    });

    it("is the person's when only TRUSTED_PROXY_HOPS declares it", async () => {
        process.env.TRUSTED_PROXY_HOPS = "1";
        expect(await recorded()).toEqual({ session: PERSON, device: PERSON });
    });

    it("is the connection's when no proxy is declared, whatever the caller's headers say", async () => {
        expect(await recorded()).toEqual({ session: PROXY, device: PROXY });
    });

    it("follows the configuration over the environment, when both say", async () => {
        process.env.TRUSTED_PROXY_HOPS = "1";
        expect(await recorded({ trustedProxyHops: 0 })).toEqual({ session: PROXY, device: PROXY });
    });
});
