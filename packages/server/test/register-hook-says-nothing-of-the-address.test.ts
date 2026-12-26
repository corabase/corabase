/**
 * Confirm-first registration does not say, by way of the app's own hook,
 * whether an address has an account.
 *
 * `beforeUserCreate` ran only for an address that was free. A hook that
 * refuses (an invitation list, a blocked domain) then answered with its
 * refusal for a free address, and "check your inbox" for one with an account.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { ApiError } from "../src/api/errors";
import type { AuthHooks } from "../src/auth/auth-hooks";
import type { CreateUserData } from "../src/auth/interfaces";
import { configureJwt } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "register-hook-secret-at-least-32-characters", accessExpiresIn: "1h" }));

const PASSWORD = "Str0ng-Passw0rd";

async function world(beforeUserCreate: NonNullable<AuthHooks["beforeUserCreate"]>, requireEmailVerification = true) {
    const created: string[] = [];
    const hashed: string[] = [];
    const w = await identityWorld({
        requireEmailVerification,
        limiters: createAuthLimiters(),
        authHooks: {
            hashPassword: async (password: string) => { hashed.push(password); return `hashed:${password}`; },
            verifyPassword: async (password: string, stored: string) => stored === `hashed:${password}`,
            beforeUserCreate,
            // As slow as another service, and only ever run for a free address.
            afterUserCreate: async (user) => { created.push(user.email); await new Promise(resolve => setTimeout(resolve, 900)); }
        }
    });
    await w.store.repo().createUser({ email: "taken@corp.com", passwordHash: "hashed:theirs", emailVerified: true, displayName: "Theirs" });
    const register = async (email: string) => {
        const startedAt = Date.now();
        const answer = await w.call("POST", "/auth/register", { email, password: PASSWORD, displayName: "Me" });
        return { ...answer, took: Date.now() - startedAt };
    };
    return { ...w, created, hashed, register };
}

const userByEmail = (w: Awaited<ReturnType<typeof world>>, email: string) => [...w.store.users.values()].find(user => user.email === email);

describe("registering when the address has to be confirmed first", () => {
    it("lets the hook refuse alike whether or not the address has an account", async () => {
        const w = await world(async () => { throw ApiError.forbidden("By invitation only", "NOT_INVITED"); });
        const taken = await w.register("taken@corp.com");
        const free = await w.register("free@corp.com");
        expect(taken.json).toEqual(free.json);
        expect(taken.status).toBe(403);
        expect(taken.json.error.code).toBe("NOT_INVITED");
    });

    it("hands the hook the same data for both, and gives neither away in the answer or the time", async () => {
        const seen: CreateUserData[] = [];
        // A hook that asks another service.
        const w = await world(async (data) => { seen.push(data); await new Promise(resolve => setTimeout(resolve, 450)); return data; });
        const taken = await w.register("taken@corp.com");
        const free = await w.register("free@corp.com");
        expect(taken.json).toEqual(free.json);
        expect(seen).toEqual(["taken@corp.com", "free@corp.com"].map(email => ({ email, passwordHash: `hashed:${PASSWORD}`, displayName: "Me" })));
        expect(w.hashed).toEqual([PASSWORD, PASSWORD]);
        // The hook outlasts the floor these answers are held to.
        expect(taken.took).toBeGreaterThanOrEqual(440);
        expect(Math.abs(taken.took - free.took)).toBeLessThan(150);
    });

    it("creates nothing for an address with an account, and touches nothing on it", async () => {
        const w = await world(async data => ({ ...data, displayName: "From the hook" }));
        const before = { ...userByEmail(w, "taken@corp.com") };
        await w.register("taken@corp.com");
        await w.register("free@corp.com");
        expect(w.created).toEqual(["free@corp.com"]);
        expect(userByEmail(w, "taken@corp.com")).toEqual(before);
        expect(userByEmail(w, "free@corp.com")?.displayName).toBe("From the hook");
    });

    it("judges the address the hook settles on", async () => {
        const w = await world(async data => ({ ...data, email: data.email.replace("+tag", "") }));
        const aliased = await w.register("taken+tag@corp.com");
        expect(aliased.status).toBe(200);
        expect(aliased.json).toEqual((await w.register("free@corp.com")).json);
        expect(w.created).toEqual(["free@corp.com"]);
    });
});

describe("registering when it does not", () => {
    it("asks the hook only about an account it is about to create", async () => {
        const seen: string[] = [];
        const w = await world(async (data) => { seen.push(data.email); return data; }, false);
        expect((await w.register("taken@corp.com")).json.error.code).toBe("EMAIL_EXISTS");
        expect((await w.register("free@corp.com")).status).toBe(201);
        expect(seen).toEqual(["free@corp.com"]);
    });
});
