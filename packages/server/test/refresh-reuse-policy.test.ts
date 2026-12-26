/**
 * A refresh token replayed after its reuse window: what happens to the session
 * is the deployment's call, `auth.refreshTokenReuse`.
 *
 * The default declines the request and leaves the session standing — not
 * reuse *detection*: a thief who refreshed first keeps the session, and the
 * owner is the one refused. `"revoke-session"` ends the sign-in for both, as
 * GoTrue does.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { createAuthRoutes, type AuthModuleConfig, type RefreshTokenReusePolicy } from "../src/auth/routes";
import { configureJwt } from "../src/auth/jwt";
import { resolveAuthOptions } from "../src/boot/options";
import type { CorabaseBootEnv } from "../src/boot/env";
import { MemoryAuthStore } from "./helpers/memory-auth-store";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "refresh-reuse-policy-secret-at-least-32", accessExpiresIn: "1h" }));

async function replayAfterWindow(policy: AuthModuleConfig["refreshTokenReuse"], thiefRotations = 1) {
    const store = new MemoryAuthStore();
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/auth", createAuthRoutes({
        authRepo: store.repo(),
        allowRegistration: true,
        authHooks: { hashPassword: async (p: string) => `hashed:${p}`, verifyPassword: async (p: string, s: string) => s === `hashed:${p}` },
        refreshTokenReuse: policy
    }));
    const post = async (path: string, body: unknown) => {
        const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return { status: res.status, json: await res.json() as { tokens?: { refreshToken: string }; error?: { code: string } } };
    };
    const signedIn = await post("/auth/register", { email: "owner@corp.com", password: "Passw0rd-Owner" });
    const stolen = signedIn.json.tokens!.refreshToken;
    /** A minute passes: whatever was superseded is past its ten-second window. */
    const wait = () => {
        for (const row of store.refreshTokens) if (row.rotatedAt) row.rotatedAt = new Date(row.rotatedAt.getTime() - 60_000);
    };
    // The thief refreshes first; the owner's copy is now superseded.
    const thief = await post("/auth/refresh", { refreshToken: stolen });
    let held = thief.json.tokens!.refreshToken;
    for (let rotation = 1; rotation < thiefRotations; rotation++) {
        wait();
        held = (await post("/auth/refresh", { refreshToken: held })).json.tokens!.refreshToken;
    }
    wait();
    const rows = store.refreshTokens.length;
    const owner = await post("/auth/refresh", { refreshToken: stolen });
    const thiefNext = await post("/auth/refresh", { refreshToken: held });
    return { owner, thiefNext, rows };
}

describe("auth.refreshTokenReuse", () => {
    it("rejects the replay and leaves the session standing by default", async () => {
        const { owner, thiefNext } = await replayAfterWindow(undefined);
        expect(owner.json.error?.code).toBe("TOKEN_ALREADY_USED");
        expect(thiefNext.status).toBe(200);
    });

    it("ends the whole sign-in with \"revoke-session\"", async () => {
        const { owner, thiefNext } = await replayAfterWindow("revoke-session");
        expect(owner.json.error?.code).toBe("SESSION_REVOKED");
        expect(thiefNext.status).toBe(401);
    });

    it("ends it however many times the thief has refreshed since", async () => {
        const { owner, thiefNext } = await replayAfterWindow("revoke-session", 4);
        expect(owner.json.error?.code).toBe("SESSION_REVOKED");
        expect(thiefNext.status).toBe(401);
    });

    it("keeps no superseded token past its window under the default", async () => {
        const { rows, thiefNext } = await replayAfterWindow("reject", 4);
        // The live token and the parent the last rotation superseded.
        expect(rows).toBe(2);
        expect(thiefNext.status).toBe(200);
    });

    it("refuses an unknown policy at boot, by name", () => {
        const policy: string = "revoke";
        // Deliberately invalid: the boot check under test must refuse a policy the type does not name.
        expect(() => createAuthRoutes({ authRepo: new MemoryAuthStore().repo(), refreshTokenReuse: policy as RefreshTokenReusePolicy }))
            .toThrow(/refreshTokenReuse is "revoke"/);
    });

    it("is read from AUTH_REFRESH_TOKEN_REUSE", () => {
        const auth = resolveAuthOptions({ NODE_ENV: "development", APP_NAME: "Corabase", AUTH_REFRESH_TOKEN_REUSE: "revoke-session" } as CorabaseBootEnv);
        expect(auth.refreshTokenReuse).toBe("revoke-session");
    });
});
