/**
 * An administrator corrects a user's address: what was mailed to the old one
 * stops working, whichever door the correction comes through.
 *
 * An invitation sent to a mistyped address stayed good after the address was
 * put right, so whoever read that inbox set the account's password. A reset
 * link, a magic link and an email code did the same, and following the old
 * address's verification link marked the new address verified. A provider
 * account that vouches for the old address went on signing in, for whoever
 * holds that address.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { Hono } from "hono";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import type { BatchWriteProps, SaveProps, UpdateManyProps } from "@corabase/types";
import { errorHandler } from "../src/api/errors";
import { RestApiGenerator } from "../src/api/rest/api-generator";
import type { HonoEnv } from "../src/api/types";
import { leavePreviousAddress } from "../src/auth/address-ownership";
import { hashToken } from "../src/auth/admin-user-ops";
import { configureJwt } from "../src/auth/jwt";
import { createHistoryRoutes } from "../src/history";
import { logger } from "../src/utils/logger";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { identityWorld, MEMBER_PASSWORD, type IdentityWorld } from "./helpers/identity-world";
import { tablesFromCollections } from "./helpers/tables";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "admin-email-change-secret-at-least-32-chars", accessExpiresIn: "1h" }));

const users: LegacyCollectionConfig = {
    slug: "users",
    name: "Users",
    table: "users",
    auth: { enabled: true },
    history: true,
    properties: {
        id: { name: "ID", type: "string", isId: "uuid" },
        email: { name: "Email", type: "string" },
        displayName: { name: "Name", type: "string", columnName: "display_name" },
        emailVerified: { name: "Verified", type: "boolean", columnName: "email_verified" }
    }
};

/** The data API over the world's own users, as an administrator. */
function dataApi(w: IdentityWorld, options: { refuseWrites?: boolean; historyValues?: Record<string, unknown> } = {}) {
    const write = async (id: unknown, values: Record<string, unknown> | undefined): Promise<Record<string, unknown>> => {
        if (options.refuseWrites) throw new Error("refused by a policy");
        const user = await w.store.repo().updateUser(String(id), values ?? {});
        if (!user) throw new Error("no such row");
        return { ...user };
    };
    const driver = fakeDataDriver({
        key: "postgres",
        fetchOne: async ({ id }) => {
            const user = w.store.users.get(String(id));
            return user ? { ...user } : undefined;
        },
        save: async ({ id, values }: SaveProps) => write(id, values),
        updateMany: async ({ updates }: UpdateManyProps) => Promise.all(updates.map(update => write(update.id, update.values))),
        batchWrite: async ({ operations }: BatchWriteProps) => Promise.all(operations.map(operation => write(operation.id, operation.values)))
    });
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/*", async (c, next) => {
        c.set("driver", driver);
        c.set("user", { uid: "admin-1", roles: ["admin"] });
        await next();
    });
    const tables = tablesFromCollections([users]);
    app.route("/", createHistoryRoutes({
        historyService: {
            fetchHistory: async () => ({ data: [], total: 0 }),
            fetchHistoryEntry: async (id) => {
                const [entity_id] = [...w.store.users.values()].filter(user => user.email.startsWith("jonh")).map(user => user.id);
                return { id, table_name: "users", entity_id, action: "update", changed_fields: null, values: options.historyValues ?? null, previous_values: null, updated_by: null, updated_at: new Date().toISOString() };
            }
        },
        tables: () => tables,
        driver,
        authAdapter: w.adapter
    }));
    app.route("/", new RestApiGenerator(tables, driver, w.adapter).generateRoutes());
    return async (method: string, path: string, body?: unknown) => {
        const res = await app.request(path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: res.status, json: await res.json() };
    };
}

type Door = [name: string, move: (w: IdentityWorld, uid: string, email: string) => Promise<{ status: number }>];

const DOORS: Door[] = [
    ["PUT /admin/users/:uid", (w, uid, email) => w.asAdmin("PUT", `/admin/users/${uid}`, { email })],
    ["PATCH /users/:id", (w, uid, email) => dataApi(w)("PATCH", `/users/${uid}`, { email })],
    ["PATCH /users/bulk", (w, uid, email) => dataApi(w)("PATCH", "/users/bulk", { updates: [{ id: uid, data: { email } }] })],
    ["POST /_batch", (w, uid, email) => dataApi(w)("POST", "/_batch", { operations: [{ op: "update", table: "users", id: uid, values: { email } }] })],
    ["a history revert", (w, uid, email) => dataApi(w, { historyValues: { id: uid, email } })("POST", `/users/${uid}/history/h1/revert`)],
    ["the adapter's userManagement", async (w, uid, email) => ({ status: await w.adapter.userManagement?.updateUser(uid, { email }) ? 200 : 404 })]
];

describe.each(DOORS)("an address corrected through %s", (door, move) => {
    it("ends an invitation sent to the old one", async () => {
        const w = await identityWorld();
        const invited = await w.asAdmin("POST", "/admin/users", { email: "jonh@corp.com" });
        const link = await w.linkTo("jonh@corp.com", "reset-password");
        expect(link).toBeDefined();

        expect((await move(w, invited.json.user.uid, "john@corp.com")).status).toBe(200);

        expect(w.store.users.get(invited.json.user.uid)?.email).toBe("john@corp.com");
        const set = await w.call("POST", "/auth/reset-password", { token: link, password: "Stranger-Pass1" });
        expect(set.json.error?.code).toBe("INVALID_TOKEN");
        expect((await w.call("POST", "/auth/login", { email: "john@corp.com", password: "Stranger-Pass1" })).status).toBe(401);
    });

    it("leaves the new one unverified, and the old one's verification link verifying nothing", async () => {
        const w = await identityWorld();
        const { user } = (await w.call("POST", "/auth/register", { email: "jonh@corp.com", password: MEMBER_PASSWORD })).json;
        const link = await w.linkTo("jonh@corp.com", "verify-email");
        expect(link).toBeDefined();

        await move(w, user.uid, "john@corp.com");
        const followed = await w.call("POST", "/auth/verify-email", { token: link, password: MEMBER_PASSWORD });
        expect(followed.json.error?.code).toBe("INVALID_TOKEN");
        expect(w.store.users.get(user.uid)?.emailVerified).toBe(false);
    });

    it("forgets that the old one was proven, and ends its magic links and its own pending change", async () => {
        const w = await identityWorld({ enableMagicLink: true });
        const member = await w.member("jonh@corp.com");
        await w.store.repo().createMagicLinkToken(member.user.uid, hashToken("old-inbox-link"), new Date(Date.now() + 60_000));
        await w.call("POST", "/auth/change-email", { newEmail: "third@corp.com", password: MEMBER_PASSWORD }, member.tokens.accessToken);
        const confirm = await w.linkTo("third@corp.com", "confirm-email-change");

        await move(w, member.user.uid, "john@corp.com");

        expect(w.store.users.get(member.user.uid)).toMatchObject({ email: "john@corp.com", emailVerified: false });
        expect((await w.call("POST", "/auth/magic-link/verify", { token: "old-inbox-link" })).json.error?.code).toBe("INVALID_TOKEN");
        expect((await w.call("POST", "/auth/confirm-email-change", { token: confirm })).json.error?.code).toBe("INVALID_TOKEN");
    });

    it("detaches the provider sign-ins the old one vouched for, keeps the others, and keeps the sessions", async () => {
        const w = await identityWorld();
        const member = await w.member("jonh@corp.com");
        const repo = w.store.repo();
        await repo.linkUserIdentity(member.user.uid, "google", "g-old", { email: "Jonh@corp.com", emailVerified: true });
        await repo.linkUserIdentity(member.user.uid, "github", "gh-1", { email: "someone@home.test", emailVerified: true });
        await repo.linkUserIdentity(member.user.uid, "spotify", "sp-1", { email: "jonh@corp.com", emailVerified: false });

        expect((await move(w, member.user.uid, "john@corp.com")).status).toBe(200);

        expect((await repo.getUserIdentities(member.user.uid)).map(identity => identity.provider).sort()).toEqual(["github", "spotify"]);
        expect((await w.call("POST", "/auth/refresh", { refreshToken: member.tokens.refreshToken })).status).toBe(200);
    });

    it("changes none of that when the address is the one they have", async () => {
        const w = await identityWorld();
        const member = await w.member("jonh@corp.com");
        await w.store.repo().createPasswordResetToken(member.user.uid, hashToken("reset-link"), new Date(Date.now() + 60_000));
        await w.store.repo().linkUserIdentity(member.user.uid, "google", "g-1", { email: "jonh@corp.com", emailVerified: true });

        await move(w, member.user.uid, "Jonh@Corp.com");

        expect(w.store.users.get(member.user.uid)?.emailVerified).toBe(true);
        expect(await w.store.repo().getUserIdentities(member.user.uid)).toHaveLength(1);
        expect((await w.call("POST", "/auth/reset-password", { token: "reset-link", password: "N3w-Passw0rd!" })).status).toBe(200);
    });

    it("changes none of that for an account stored with capitals, saved as it is", async () => {
        const w = await identityWorld();
        const member = await w.member("jonh@corp.com");
        // Written by an import, or by a release that stored addresses as typed.
        const stored = w.store.users.get(member.user.uid);
        if (!stored) throw new Error("no such user");
        stored.email = "jonh@Corp.com";
        await w.store.repo().createPasswordResetToken(member.user.uid, hashToken("reset-link"), new Date(Date.now() + 60_000));

        expect((await move(w, member.user.uid, "jonh@Corp.com")).status).toBe(200);

        // A revert to the value the row holds writes nothing; every other door stores the address normalized.
        const email = door === "a history revert" ? "jonh@Corp.com" : "jonh@corp.com";
        expect(w.store.users.get(member.user.uid)).toMatchObject({ email, emailVerified: true });
        expect((await w.call("POST", "/auth/reset-password", { token: "reset-link", password: "N3w-Passw0rd!" })).status).toBe(200);
    });
});

describe("an address corrected on an auth repository that cannot detach a sign-in", () => {
    it("is corrected all the same, and says what it left", async () => {
        const w = await identityWorld();
        const { user } = (await w.call("POST", "/auth/register", { email: "jonh@corp.com", password: MEMBER_PASSWORD })).json;
        const { unlinkUserIdentity: _cannot, ...repo } = w.store.repo();
        await repo.linkUserIdentity(user.uid, "google", "g-old", { email: "jonh@corp.com", emailVerified: true });
        const link = await w.linkTo("jonh@corp.com", "verify-email");

        await leavePreviousAddress(repo, user.uid, { previousEmail: "jonh@corp.com", verified: false });

        expect((await w.call("GET", `/auth/verify-email?token=${link}`)).json.error?.code).toBe("INVALID_TOKEN");
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("cannot detach"), expect.objectContaining({ uid: user.uid, providers: ["google"] }));
    });
});

describe("an address corrected through the data API", () => {
    it("is answered as unverified in the same write", async () => {
        const w = await identityWorld();
        const member = await w.member("jonh@corp.com");
        const patched = await dataApi(w)("PATCH", `/users/${member.user.uid}`, { email: "john@corp.com" });
        expect(patched.json).toMatchObject({ email: "john@corp.com", emailVerified: false });
    });

    it("stays verified when the administrator says so in the same request, its old links dead all the same", async () => {
        const w = await identityWorld();
        const { user } = (await w.call("POST", "/auth/register", { email: "jonh@corp.com", password: MEMBER_PASSWORD })).json;
        const link = await w.linkTo("jonh@corp.com", "verify-email");
        await dataApi(w)("PATCH", `/users/${user.uid}`, { email: "john@corp.com", emailVerified: true });
        expect(w.store.users.get(user.uid)?.emailVerified).toBe(true);
        expect((await w.call("GET", `/auth/verify-email?token=${link}`)).json.error?.code).toBe("INVALID_TOKEN");
    });

    it("ends nothing when the write is refused", async () => {
        const w = await identityWorld();
        const member = await w.member("jonh@corp.com");
        await w.store.repo().createPasswordResetToken(member.user.uid, hashToken("reset-link"), new Date(Date.now() + 60_000));

        const refused = await dataApi(w, { refuseWrites: true })("PATCH", `/users/${member.user.uid}`, { email: "john@corp.com" });
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(w.store.users.get(member.user.uid)?.emailVerified).toBe(true);
        expect((await w.call("POST", "/auth/reset-password", { token: "reset-link", password: "N3w-Passw0rd!" })).status).toBe(200);
    });
});
