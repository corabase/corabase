/**
 * The times `@corabase/server` keeps for itself — API keys, device sign-in, the
 * MCP endpoint's OAuth grants, rate-limit buckets — are right whatever zone the
 * database session is in.
 *
 * Their statements run on a real Postgres (PGlite), whose times come back as
 * the text Postgres wrote, offset and all: what the Postgres driver's
 * `executeSql` answers. `auth-times-session-zone.test.ts` asks the same of the
 * auth tables.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { createHash, randomUUID } from "node:crypto";
import { PGlite, types } from "@electric-sql/pglite";
import type { DataDriver } from "@corabase/types";
import { CORABASE_USER_ROLE } from "@corabase/common";
import { fakeDataDriver } from "./helpers/spg-c-socket";
import { identityOfKey } from "../../server/src/auth/api-keys/api-key-middleware";
import { createApiKeyStore } from "../../server/src/auth/api-keys/api-key-store";
import { createDeviceLoginStore } from "../../server/src/auth/device-login-store";
import { createSqlRateLimitStore } from "../../server/src/auth/sql-rate-limit-store";
import { createOAuthStore } from "../../server/src/mcp/oauth-store";

const MINUTE = 60_000;

/** Fails when a store is not offered, which every case here would otherwise pass for the wrong reason. */
function offered<T>(store: T | null | undefined): T {
    if (!store) throw new Error("the store was not offered over a SQL-capable driver");
    return store;
}

let pglite: PGlite;
let driver: DataDriver;

beforeAll(async () => {
    pglite = new PGlite();
    await pglite.waitReady;
    await pglite.exec(`CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN; CREATE SCHEMA cora`);
    const asWritten = { parsers: { [types.TIMESTAMPTZ]: (value: string) => value } };
    driver = {
        ...fakeDataDriver(),
        admin: {
            async executeSql(sql: string, options?: { params?: unknown[] }) {
                if (options?.params) return (await pglite.query<Record<string, unknown>>(sql, options.params, asWritten)).rows;
                const results = await pglite.exec(sql, asWritten);
                return (results[results.length - 1]?.rows ?? []) as Record<string, unknown>[];
            }
        }
    };
}, 60_000);

afterAll(async () => {
    await pglite.close();
});

describe.each(["UTC", "Europe/Madrid", "America/New_York", "Asia/Kolkata"])("with the session in %s", (zone) => {
    beforeEach(async () => {
        await pglite.exec(`SET TIME ZONE '${zone}'`);
    });

    it("an API key works until it expires", async () => {
        const store = offered(createApiKeyStore(driver));
        await store.ensureTable();
        for (const [minutes, live] of [[-20, false], [20, true]] as const) {
            const expires_at = new Date(Date.now() + minutes * MINUTE).toISOString();
            const { key } = await store.createApiKey({
                name: "k",
kind: "service",
scopes: ["data:read"],
roles: [],
owner_uid: null,
rate_limit: null,
expires_at
            }, "tester");
            const found = offered(await store.findByKeyHash(createHash("sha256").update(key).digest("hex")));
            expect(found.expires_at).toBe(expires_at);
            expect(Math.abs(Date.now() - Date.parse(found.created_at))).toBeLessThan(MINUTE);
            expect("message" in await identityOfKey(found)).toBe(!live);
        }
    });

    it("a device sign-in is approved and taken until it expires", async () => {
        const store = offered(createDeviceLoginStore(driver));
        await store.ensureTables();
        for (const [minutes, live] of [[-20, false], [20, true]] as const) {
            const device = randomUUID();
            const userCode = randomUUID();
            const expiresAt = new Date(Date.now() + minutes * MINUTE);
            await store.create(device, {
                userCode,
clientName: "cli",
requestIp: "",
requestUserAgent: "",
expiresAt,
intervalSeconds: 5
            });
            expect(await store.findByUserCode(userCode)).toMatchObject({ expiresAt,
expired: !live });
            expect((await store.poll(device))?.expired).toBe(!live);
            expect(await store.decide(userCode, { approve: true,
uid: "u",
aal: "aal1" })).toBe(live);
            const taken = await store.consume(device);
            expect(taken !== null).toBe(live);
            // Compared with the account's sign-out-everywhere mark.
            if (taken) expect(Math.abs(Date.now() - taken.decidedAt.getTime())).toBeLessThan(MINUTE);
        }
    });

    it("an MCP code and refresh token are redeemed until they expire", async () => {
        const store = offered(createOAuthStore(driver));
        await store.ensureTables();
        const grant = { clientId: "c",
uid: `u-${zone}`,
roles: [],
scope: "data:read",
resource: "https://x.test/mcp" };
        await store.recordConsent(grant.uid, grant.clientId, grant.scope);
        for (const [minutes, live] of [[-20, false], [20, true]] as const) {
            const expiresAt = new Date(Date.now() + minutes * MINUTE);
            const code = randomUUID();
            const token = randomUUID();
            await store.saveAuthorizationCode(code, {
                ...grant,
redirectUri: "https://x.test/cb",
codeChallenge: "c",
codeChallengeMethod: "S256"
            }, expiresAt);
            await store.saveRefreshToken(token, { ...grant,
family: randomUUID() }, expiresAt);

            const [listed] = await store.listGrants(grant.uid);
            expect(listed.activeTokens).toBe(live ? 1 : 0);
            expect(Math.abs(Date.now() - Date.parse(listed.grantedAt))).toBeLessThan(MINUTE);
            expect(await store.consumeAuthorizationCode(code) !== null).toBe(live);
            expect(await store.peekRefreshToken(token) !== null).toBe(live);
            expect(await store.consumeRefreshToken(token) !== null).toBe(live);
        }
    });

    it("a rate-limit bucket is kept for its window and the one after", async () => {
        const store = offered(createSqlRateLimitStore(driver));
        try {
            const key = randomUUID();
            expect((await store.hit(key, MINUTE, 1)).allowed).toBe(true);
            const { rows } = await pglite.query<{ left: number }>(
                "SELECT EXTRACT(EPOCH FROM expires_at - now())::float8 AS left FROM cora.rate_limit_hits WHERE key = $1", [key]);
            expect(rows[0].left).toBeGreaterThan(55);
            expect(rows[0].left).toBeLessThanOrEqual(120);
        } finally {
            store.dispose?.();
        }
    });
});
