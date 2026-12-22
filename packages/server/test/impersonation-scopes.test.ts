/**
 * What a session may do while it acts as somebody else: what both the caller
 * and the user they act as may do. An auth adapter can name either's scopes.
 */
import { describe, it, expect, jest } from "@jest/globals";
import { Hono } from "hono";
import type { AuthenticatedUser, DataDriver } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { createAdapterAuthMiddleware } from "../src/auth/adapter-middleware";
import { decideImpersonation } from "../src/auth/impersonation";
import { hasScope } from "../src/functions/context";
import { fakeAuthAdapter } from "./helpers/server-b-g1-auth-adapter";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const person = (uid: string, roles: string[], scopes?: string[]): AuthenticatedUser =>
    ({ uid, roles, email: `${uid}@example.test`, isAdmin: roles.includes("admin"), ...(scopes ? { scopes } : {}) });

const people = new Map([
    person("admin", ["admin"]),
    person("reader", ["admin"], ["data:read", "users:read"]),
    person("poster", ["admin"], ["data:read:posts", "data:write"]),
    person("plain", ["editor"]),
    person("narrow", ["editor"], ["data:read"])
].map(user => [user.uid, user]));

const resolveUser = async (uid: string) => people.get(uid) ?? null;

const driver: DataDriver = {
    key: "postgres",
    initialised: true,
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
    adapter: fakeAuthAdapter({
        verifyRequest: async (request: Request) => people.get(request.headers.get("authorization")?.slice("Bearer ".length) ?? "") ?? null,
        resolveUser
    }),
    driver
}));
const asked = ["data:read", "data:write", "users:read"];
app.get("/held", c => c.json({
    any: asked.filter(scope => hasScope(c, scope)),
    posts: asked.filter(scope => hasScope(c, scope, "posts"))
}));

async function held(caller: string, headers: Record<string, string>): Promise<unknown> {
    const response = await app.request("/held", { headers: { Authorization: `Bearer ${caller}`, ...headers } });
    expect(response.status).toBe(200);
    return response.json();
}

describe.each(["x-corabase-impersonate", "x-corabase-simulate-user-id"])("%s", header => {
    it.each([
        ["admin", "plain", { any: ["data:read", "data:write"], posts: ["data:read", "data:write"] }],
        ["admin", "narrow", { any: ["data:read"], posts: ["data:read"] }],
        ["reader", "plain", { any: ["data:read"], posts: ["data:read"] }],
        ["poster", "narrow", { any: [], posts: ["data:read"] }]
    ])("%s as %s holds what both hold", async (caller, target, expected) => {
        expect(await held(caller, { [header]: target })).toEqual(expected);
    });
});

describe("decideImpersonation, which the socket asks", () => {
    const decide = async (caller: string, target: string) => {
        const user = people.get(caller)!;
        const decision = await decideImpersonation({ requestedUid: target, credential: "session", caller: user, resolveUser });
        if ("refused" in decision) throw decision.refused;
        return decision.granted.scopes;
    };

    it("answers the scopes both hold, and none when neither is narrowed", async () => {
        expect(await decide("admin", "plain")).toBeUndefined();
        expect(await decide("admin", "narrow")).toEqual(["data:read"]);
        expect(await decide("reader", "plain")).toEqual(["data:read"]);
        expect(await decide("poster", "narrow")).toEqual(["data:read:posts"]);
    });
});
