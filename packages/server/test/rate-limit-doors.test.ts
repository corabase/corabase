/**
 * Every limit a backend enforces follows its one `rateLimit` configuration.
 *
 * `rateLimit.trustedProxyHops` reached the data limiters and no others. Behind
 * a proxy the sign-in, reset and MFA limits, a function's `rateLimit` and an
 * RPC's own limit then all counted the proxy: everyone shared one address, and
 * one person's failed sign-ins locked everybody out. The three OAuth limiters
 * counted in memory of their own besides, while every other limit was shared
 * across replicas.
 *
 * A real backend is booted, with a store that writes down each key it is asked
 * about, and every door that counts by address is knocked on. A new limiter
 * built by hand is what the last test is for.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { json, type DataDriver, type DataRateLimitCaller, type InitializedDriver, type RealtimeSocketOptions } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import type { RateLimitDecision, RateLimitStore } from "../src/auth/rate-limit-store";
import { fakeBootstrapper, fakeDataDriver, fakeRealtimeProvider, idleServer } from "./helpers/server-b-fakes";
import { tablesFrom } from "./helpers/tables";

jest.mock("../src/utils/logger", () => ({
    ...jest.requireActual<Record<string, unknown>>("../src/utils/logger"),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

import { initializeCorabaseBackend, type CorabaseBackendConfig } from "../src/init";
import { defineFunction } from "../src/functions/define-function";
import { checkRateLimit, rateLimit } from "../src/functions/rate-limit";
import { defineRpc } from "../src/schema";
import { generateMcpAccessToken } from "../src/auth/jwt";
import { defaultAuthLimiter } from "../src/auth/rate-limiter";

const PUBLIC_URL = "https://app.example.com";

/** A store that lets everything through and writes down the keys it was asked about. */
function recordingStore(): RateLimitStore & { keys: string[] } {
    const keys: string[] = [];
    return {
        keys,
        async hit(key, _windowMs, limit): Promise<RateLimitDecision> {
            keys.push(key);
            return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
        }
    };
}

const PROXIED = { "x-forwarded-for": "6.6.6.6, 1.1.1.1" };

interface Booted {
    app: Hono<HonoEnv>;
    socket: NonNullable<RealtimeSocketOptions["dataRateLimit"]> | undefined;
}

const stops: (() => Promise<unknown>)[] = [];
const savedUrl = process.env.CORABASE_PUBLIC_URL;
afterEach(async () => {
    if (savedUrl === undefined) delete process.env.CORABASE_PUBLIC_URL;
    else process.env.CORABASE_PUBLIC_URL = savedUrl;
    await Promise.all(stops.splice(0).map(stop => stop()));
});

async function boot(rateLimitConfig: CorabaseBackendConfig["rateLimit"]): Promise<Booted> {
    process.env.CORABASE_PUBLIC_URL = PUBLIC_URL;
    const uploads = mkdtempSync(path.join(tmpdir(), "rate-limit-doors-"));
    stops.push(async () => rmSync(uploads, { recursive: true, force: true }));
    const app = new Hono<HonoEnv>();
    const driver: DataDriver = Object.assign(fakeDataDriver({
        key: "postgres",
        fetchCollection: async () => [],
        admin: { executeSql: async (sql: string) => sql.includes("to_regclass") ? [{ present: "t" }] : [] }
    }), { withAuth: async () => fakeDataDriver({ key: "postgres", fetchCollection: async () => [] }) });
    let socket: Booted["socket"];
    const backend = await initializeCorabaseBackend({
        app,
        server: idleServer(),
        cronPersistence: false,
        ...tablesFrom([{ slug: "notes", name: "Notes", properties: { name: { type: "string", name: "Name" } } }]),
        rpc: [defineRpc("quote", { access: "public", args: { id: json.string() } })],
        functions: {
            limited: defineFunction((fn) => {
                fn.post("/route", rateLimit({ name: "route", limit: 5, windowMs: 60_000 }), (c) => c.text("ok"));
                fn.post("/inline", async (c) => c.json(await checkRateLimit(c, { name: "inline", limit: 5, windowMs: 60_000 })));
            })
        },
        surfaces: { mcp: true },
        storage: { type: "local", basePath: uploads },
        bootstrappers: [fakeBootstrapper({ driver, realtimeProvider: fakeRealtimeProvider() } satisfies Partial<InitializedDriver>, {
            async initializeAuth() {
                return {
                    userService: {},
                    authRepository: {
                        getUserRoleIds: async () => [],
                        getTokensValidAfter: async () => null,
                        getUserByEmail: async () => null
                    }
                };
            },
            async initializeWebsockets(_server, _realtime, _driver, _config, _adapter, options) {
                socket = options?.dataRateLimit;
            }
        })],
        auth: { requireAuth: false, jwtSecret: "rate-limit-doors-secret-0123456789-abcdef", emailOtp: true, magicLink: true },
        rateLimit: rateLimitConfig
    });
    stops.push(() => backend.shutdown(100));
    return { app, socket };
}

type Knock = (booted: Booted) => Promise<unknown>;

const post = (url: string, body: unknown = {}): Knock => async ({ app }) => app.request(url, {
    method: "POST",
    headers: { ...PROXIED, "content-type": "application/json" },
    body: JSON.stringify(body)
});
const get = (url: string): Knock => async ({ app }) => app.request(url, { headers: PROXIED });

/** Limits on guessing a credential, on mail, and on anonymous writes: they hold whatever the data API's do. */
const CREDENTIAL_DOORS: Record<string, Knock> = {
    "POST /auth/login": post("/api/auth/login", { email: "a@example.com", password: "x" }),
    "POST /auth/register": post("/api/auth/register", { email: "a@example.com", password: "x" }),
    "GET /auth/config": get("/api/auth/config"),
    "POST /auth/forgot-password, naming no address": post("/api/auth/forgot-password"),
    "POST /auth/reset-password": post("/api/auth/reset-password"),
    "POST /auth/magic-link, naming no address": post("/api/auth/magic-link"),
    "POST /oauth/register": post("/api/oauth/register"),
    "POST /oauth/token": post("/api/oauth/token"),
    "GET /oauth/authorize": get("/api/oauth/authorize")
};

/** Limits the app's own code asked for. */
const DECLARED_DOORS: Record<string, Knock> = {
    "a function's rateLimit": post("/api/functions/limited/route"),
    "a function's checkRateLimit": post("/api/functions/limited/inline"),
    "an RPC's own limit": post("/api/rpc/quote", { id: "1" })
};

/** The data API's per-caller allowance, which `rateLimit.enabled: false` switches off. */
const DATA_DOORS: Record<string, Knock> = {
    "GET /data": get("/api/data/notes"),
    "GET /storage": get("/api/storage/file/x"),
    "a call to an RPC": post("/api/rpc/undeclared"),
    "GET /functions": get("/api/functions/limited/none"),
    "POST /mcp": async ({ app }) => {
        // `/mcp` answers nobody it cannot name, so it counts a user, never an address.
        const token = await generateMcpAccessToken({
            uid: "u1", roles: [], scope: "data:read", clientId: "c", aud: `${PUBLIC_URL}/mcp`, iss: PUBLIC_URL
        }, 3600);
        return app.request("/mcp", {
            method: "POST",
            headers: { ...PROXIED, "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        });
    },
    "the realtime socket": async ({ socket }) => {
        const connection: DataRateLimitCaller = { header: name => name === "x-forwarded-for" ? PROXIED[name] : undefined, socketAddress: "10.0.0.1" };
        return socket?.(connection);
    }
};

const caller = (door: string) => door === "POST /mcp" ? "user:u1" : "1.1.1.1";
const isOwn = (key: string) => !key.startsWith("ip:");

describe("with rateLimit.trustedProxyHops: 1 and a shared store", () => {
    it.each(Object.entries({ ...CREDENTIAL_DOORS, ...DECLARED_DOORS, ...DATA_DOORS }))(
        "%s counts the caller the proxy reports, in the shared store", async (door, knock) => {
            const store = recordingStore();
            const booted = await boot({ trustedProxyHops: 1, store });
            store.keys.length = 0;
            await knock(booted);

            // A door with a limit of its own must be seen counting under it:
            // the data allowance in front of it is another door.
            const keys = door in DATA_DOORS ? store.keys : store.keys.filter(isOwn);
            expect(keys.length).toBeGreaterThan(0);
            expect(keys.filter(key => !key.endsWith(caller(door)))).toEqual([]);
        });
});

describe("with rateLimit.enabled: false", () => {
    it.each(Object.entries({ ...CREDENTIAL_DOORS, ...DECLARED_DOORS }))("%s is still limited", async (_door, knock) => {
        const store = recordingStore();
        const booted = await boot({ enabled: false, trustedProxyHops: 1, store });
        store.keys.length = 0;
        await knock(booted);
        expect(store.keys.length).toBeGreaterThan(0);
        expect(store.keys.filter(key => !isOwn(key) || !key.endsWith("1.1.1.1"))).toEqual([]);
    });

    it.each(Object.entries(DATA_DOORS))("%s is not", async (_door, knock) => {
        const store = recordingStore();
        const booted = await boot({ enabled: false, trustedProxyHops: 1, store });
        store.keys.length = 0;
        await knock(booted);
        expect(store.keys).toEqual([]);
    });
});

it("one person's sign-in attempts do not lock out another behind the same proxy", async () => {
    const { app } = await boot({ trustedProxyHops: 1 });
    const reset = async (address: string) => (await app.request("/api/auth/reset-password", {
        method: "POST",
        headers: { "x-forwarded-for": address, "content-type": "application/json" },
        body: "{}"
    })).status;
    for (let i = 0; i < 50; i++) await reset("1.1.1.1");
    expect(await reset("1.1.1.1")).toBe(429);
    expect(await reset("2.2.2.2")).not.toBe(429);
});

it("the limiters exported as constants follow the default backend's rule", async () => {
    const store = recordingStore();
    await boot({ trustedProxyHops: 1, store });
    store.keys.length = 0;
    const own = new Hono<HonoEnv>();
    own.post("/", defaultAuthLimiter, c => c.text("ok"));
    await own.request("/", { method: "POST", headers: PROXIED });
    expect(store.keys).toEqual(["auth-default:1.1.1.1"]);
});

it("no limiter in the server is built outside the backend's own set", () => {
    // `createRateLimiter(…)` on its own has a private store and only the
    // environment's proxy count. A backend's limiter comes from
    // `AuthLimiters.named` or `createDataRateLimiter`.
    const root = path.join(__dirname, "../src");
    const callers = readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
        .filter(file => /\bcreateRateLimiter\(/.test(readFileSync(path.join(root, file), "utf8").replace(/^\s*(\*|\/\/).*$/gm, "")))
        .map(file => file.split(path.sep).join("/"));
    expect(callers).toEqual(["auth/rate-limiter.ts"]);
});
