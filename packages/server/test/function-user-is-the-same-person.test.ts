/**
 * `getUser(c)` and what a hook is told do not depend on how a request came to
 * run as somebody: on their own session, or as an administrator acting as them.
 */
import { describe, it, expect, jest, beforeAll } from "@jest/globals";
import { Hono } from "hono";
import type { DataDriver } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { createAdapterAuthMiddleware } from "../src/auth/adapter-middleware";
import { createBuiltinAuthAdapter } from "../src/auth/builtin-auth-adapter";
import type { AuthRepository, UserData } from "../src/auth/interfaces";
import { configureJwt, generateAccessToken } from "../src/auth/jwt";
import type { ScopeIdentity } from "../src/auth/rls-scope";
import { getUser } from "../src/functions/context";
import { partialAuthRepository, storedUser } from "./helpers/server-a-g3-auth-repository";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const accounts = new Map([
    ["admin", { user: storedUser("admin"), roles: ["admin"] }],
    ["member", { user: storedUser("member"), roles: ["editor"] }],
    ["plain", { user: storedUser("plain"), roles: [] }]
]);

// What a project puts on its tokens: something for one person, nothing for the
// other, and values JSON writes in its own way.
const customizeAccessToken = async (claims: Record<string, unknown>, user: UserData) => ({
    ...claims,
    org: user.id === "member" ? "acme" : undefined,
    ...(user.id === "member" ? { since: new Date(0), seats: { used: 1, left: undefined } } : {})
});

const stores: [string, Partial<AuthRepository>][] = [
    ["a store that reads the account in one statement", {
        getAccountAccessState: async id => {
            const found = accounts.get(id);
            return found ? { roles: found.roles, email: found.user.email, tokensValidAfter: null } : null;
        }
    }],
    ["a store that reads the account and its roles", { getUserWithRoles: async id => accounts.get(id) ?? null }]
];

describe.each(stores)("%s", (_name, store) => {
    const scoped: ScopeIdentity[] = [];
    const driver: DataDriver & { withAuth(user: ScopeIdentity): Promise<DataDriver> } = {
        key: "postgres",
        initialised: true,
        withAuth: async user => { scoped.push(user); return driver; },
        fetchCollection: async () => [],
        fetchOne: async () => undefined,
        save: async () => ({ id: "1", values: {} }),
        delete: async () => undefined,
        checkUniqueField: async () => true,
        count: async () => 0
    };
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/*", createAdapterAuthMiddleware({
        adapter: createBuiltinAuthAdapter({
            authRepository: partialAuthRepository({
                getUserById: async (id: string) => accounts.get(id)?.user ?? null,
                getUserRoleIds: async (id: string) => accounts.get(id)?.roles ?? [],
                ...store
            }),
            authHooks: { customizeAccessToken }
        }),
        driver
    }));
    app.get("/me", c => c.json(getUser(c)));

    async function seen(token: string, headers: Record<string, string> = {}) {
        const response = await app.request("/me", { headers: { Authorization: `Bearer ${token}`, ...headers } });
        expect(response.status).toBe(200);
        return { user: await response.json(), hook: scoped.at(-1) };
    }

    const session = async (id: string) => {
        const { user, roles } = accounts.get(id)!;
        return generateAccessToken(id, roles, "aal1", await customizeAccessToken({}, user));
    };

    beforeAll(() => configureJwt({ secret: "function-user-unit-secret-0123456789abcdef", accessExpiresIn: "1h" }));

    it.each(["member", "plain"])("tells a function and a hook the same about %s", async id => {
        const own = await seen(await session(id));
        const admin = await session("admin");
        expect(await seen(admin, { "x-corabase-impersonate": id })).toStrictEqual(own);
        expect(await seen(admin, { "x-corabase-simulate-user-id": id })).toStrictEqual(own);
        expect(own.user).toMatchObject({ uid: id, email: `${id}@example.test`, roles: accounts.get(id)!.roles, isAnonymous: false });
    });

    it("hands a function the token's own claims, and none that would rename the caller", async () => {
        const { user } = await seen(await session("member"));
        expect(user).toMatchObject({ org: "acme", since: "1970-01-01T00:00:00.000Z", seats: { used: 1 } });
        const forged = await generateAccessToken("member", ["editor"], "aal1", { email: "someone@else.test", uid: "admin", roles: ["admin"] });
        expect((await seen(forged)).user).toMatchObject({ uid: "member", email: "member@example.test", roles: ["editor"] });
    });
});
