/**
 * `refreshTokenReuse: "revoke-session"` against a real Postgres (PGlite): a
 * replayed refresh token ends its session however many rotations ago it was
 * superseded, and the rows kept to know that are swept once they expire.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { configureJwt, createBuiltinAuthAdapter, type AuthRepository } from "@corabase/server";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";

let pglite: PGlite;
let repo: PostgresAuthRepository;

beforeAll(async () => {
    configureJwt({ secret: "refresh-reuse-after-rotations-secret-32-chars", accessExpiresIn: "1h" });
    pglite = new PGlite();
    await pglite.waitReady;
    // PGlite takes the machine's zone; a server's database runs in UTC.
    await pglite.exec("SET TIME ZONE 'UTC'");
    const db = drizzle(pglite);
    await ensureAuthTablesExist(db);
    repo = new PostgresAuthRepository(db);
}, 60_000);

beforeEach(async () => {
    await pglite.exec("DELETE FROM cora.refresh_tokens");
});

afterAll(async () => {
    await pglite.close();
});

const rows = async () => (await pglite.query<{ n: number }>("SELECT count(*)::int AS n FROM cora.refresh_tokens")).rows[0].n;

/** A minute passes: whatever was superseded is past its ten-second window. */
const wait = () => pglite.exec("UPDATE cora.refresh_tokens SET rotated_at = rotated_at - interval '1 minute' WHERE rotated_at IS NOT NULL");

async function session(refreshTokenReuse: "reject" | "revoke-session") {
    // The prune runs behind the answer: held here so a test can wait for it.
    const pruned: Promise<void>[] = [];
    const authRepository: AuthRepository = new Proxy(repo, {
        get(target, key) {
            if (key === "pruneRefreshTokens") {
                return (...args: Parameters<PostgresAuthRepository["pruneRefreshTokens"]>) => {
                    const done = target.pruneRefreshTokens(...args);
                    pruned.push(done);
                    return done;
                };
            }
            const member: unknown = Reflect.get(target, key);
            return typeof member === "function" ? member.bind(target) : member;
        }
    });
    const adapter = createBuiltinAuthAdapter({ authRepository, refreshTokenReuse, allowRegistration: true });
    const routes = adapter.createAuthRoutes?.();
    if (!routes) throw new Error("no auth routes");
    const request = async (path: string, init: RequestInit) => routes.fetch(new Request(`http://localhost${path}`, init));
    const refresh = async (refreshToken: string) => {
        const res = await request("/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken }) });
        await Promise.all(pruned);
        const json = await res.json() as { tokens?: { refreshToken: string }; error?: { code: string } };
        return { status: res.status, token: json.tokens?.refreshToken ?? "", code: json.error?.code };
    };
    const registered = await request("/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `${refreshTokenReuse}-${Date.now()}@corp.test`, password: "Passw0rd-Owner" })
    });
    const { tokens } = await registered.json() as { tokens: { refreshToken: string } };
    return { stolen: tokens.refreshToken, refresh };
}

async function rotate(refresh: Awaited<ReturnType<typeof session>>["refresh"], from: string, times: number) {
    let held = from;
    for (let i = 0; i < times; i++) {
        const next = await refresh(held);
        expect(next.status).toBe(200);
        held = next.token;
        await wait();
    }
    return held;
}

describe("a refresh token replayed several rotations later", () => {
    it("ends the session under \"revoke-session\"", async () => {
        const { stolen, refresh } = await session("revoke-session");
        const held = await rotate(refresh, stolen, 4);

        expect((await refresh(stolen)).code).toBe("SESSION_REVOKED");
        expect((await refresh(held)).status).toBe(401);
    });

    it("leaves the rows it needs until they expire, then the next refresh or the sweep takes them", async () => {
        const { stolen, refresh } = await session("revoke-session");
        const held = await rotate(refresh, stolen, 4);
        expect(await rows()).toBe(5);

        await pglite.exec("UPDATE cora.refresh_tokens SET expires_at = now() - interval '1 second' WHERE rotated_at IS NOT NULL");
        const next = await refresh(held);
        expect(next.status).toBe(200);
        expect(await rows()).toBe(2);

        await pglite.exec("UPDATE cora.refresh_tokens SET expires_at = now() - interval '1 second'");
        await repo.deleteExpiredTokens();
        expect(await rows()).toBe(0);
    });

    it("is unknown under the default, which keeps a superseded row only for its window", async () => {
        const { stolen, refresh } = await session("reject");
        const held = await rotate(refresh, stolen, 4);
        expect(await rows()).toBe(2);
        expect((await refresh(stolen)).status).toBe(401);
        expect((await refresh(held)).status).toBe(200);
    });
});
