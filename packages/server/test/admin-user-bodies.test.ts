/**
 * The admin user routes check a body before they read it.
 *
 * `POST /admin/users` with `null` was a 500, and `PUT` stored the number 5 as
 * an address, an object as a name: whatever the driver would coerce.
 */
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "admin-user-bodies-secret-0123456789-0123", accessExpiresIn: "1h" }));

const everywhere: [string, unknown][] = [
    ["body", null], ["body", []], ["body", "x"], ["body", 5],
    ["displayName", { displayName: { a: 1 } }], ["displayName", { displayName: 5 }], ["displayName", { displayName: "x".repeat(256) }],
    ["password", { password: 12345678 }], ["password", { password: ["Passw0rd-Member"] }], ["password", { password: `Aa1${"x".repeat(200)}` }],
    ["email", { email: 5 }], ["email", { email: ["a@corp.com"] }], ["email", { email: { a: 1 } }], ["email", { email: "nobody" }], ["email", { email: `${"x".repeat(320)}@corp.com` }]
];
/** A field that is wrong goes with an address that is right, unless it is the address. */
const withAddress = (body: unknown) => typeof body === "object" && body !== null && !Array.isArray(body) ? { email: "new@corp.com", ...body } : body;

describe("POST /admin/users", () => {
    it.each([...everywhere, ["photoUrl", { photoUrl: 5 }], ["invite", { invite: "no" }], ["skipPasswordPolicy", { skipPasswordPolicy: "yes" }]])("refuses a wrong %s: %j", async (field, body) => {
        const w = await identityWorld();
        const made = await w.asAdmin("POST", "/admin/users", withAddress(body));
        expect([made.status, made.json.error.code]).toEqual([400, "INVALID_INPUT"]);
        expect(made.json.error.message).toContain(field);
        expect(w.store.users.size).toBe(1);
    });

    it("says an address is missing, and takes null and empty for the fields left out", async () => {
        const w = await identityWorld();
        for (const email of [undefined, null, ""]) {
            expect(await w.asAdmin("POST", "/admin/users", { email })).toMatchObject({ status: 400, json: { error: { message: "Email is required" } } });
        }
        const made = await w.asAdmin("POST", "/admin/users", { email: " New@Corp.com ", displayName: null, password: "", photoUrl: null, roles: null, metadata: null });
        expect(made).toMatchObject({ status: 201, json: { user: { email: "new@corp.com", displayName: null }, invitationSent: true } });
    });
});

describe("PUT /admin/users/:uid", () => {
    it.each([...everywhere, ["email", { email: null }], ["email", { email: "" }], ["disabled", { disabled: "yes" }]])("refuses a wrong %s: %j", async (field, body) => {
        const w = await identityWorld();
        const { user } = await w.member("ann@corp.com");
        const before = { ...w.store.users.get(user.uid) };
        const edited = await w.asAdmin("PUT", `/admin/users/${user.uid}`, body);
        expect([edited.status, edited.json.error.code]).toEqual([400, "INVALID_INPUT"]);
        expect(edited.json.error.message).toContain(field);
        expect(w.store.users.get(user.uid)).toEqual(before);
    });

    it("clears a name with null", async () => {
        const w = await identityWorld();
        const { user } = await w.member("ann@corp.com");
        await w.asAdmin("PUT", `/admin/users/${user.uid}`, { displayName: "Ann" });
        expect((await w.asAdmin("PUT", `/admin/users/${user.uid}`, { displayName: null })).json.user.displayName).toBeNull();
    });
});

describe("POST /admin/users/:uid/reset-password", () => {
    it.each([["body", null], ["body", []], ["password", { password: 12345678 }], ["password", { password: { a: 1 } }]])("refuses a wrong %s: %j", async (field, body) => {
        const w = await identityWorld();
        const { user } = await w.member("ann@corp.com");
        const reset = await w.asAdmin("POST", `/admin/users/${user.uid}/reset-password`, body);
        expect([reset.status, reset.json.error.code]).toEqual([400, "INVALID_INPUT"]);
        expect(reset.json.error.message).toContain(field);
    });

    it("still takes no body at all", async () => {
        const w = await identityWorld();
        const { user } = await w.member("ann@corp.com");
        expect((await w.asAdmin("POST", `/admin/users/${user.uid}/reset-password`)).status).toBe(200);
    });
});
