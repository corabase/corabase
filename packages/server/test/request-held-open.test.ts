/**
 * A request is judged when it has arrived, not when it starts.
 *
 * The caller used to be judged from the headers, and the body waited for after
 * that, for as long as the client liked (Node lets a request take five
 * minutes). So whoever held a session could open a request, send all of it but
 * the last byte, and let it finish after the session was ended or the account
 * demoted: an administrator who had been demoted gave themselves `admin` back,
 * and a stolen session linked its own provider account after its owner had
 * signed out everywhere.
 */
import { beforeAll, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import { createServer } from "node:http";
import { z } from "zod";
import { col, defineTable, type AuthenticatedUser, type BackendBootstrapper } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { initializeCorabaseBackend } from "../src/init";
import { createCustomAuthAdapter } from "../src/auth/custom-auth-adapter";
import { configureJwt } from "../src/auth/jwt";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { identityWorld, MEMBER_PASSWORD, type IdentityWorld } from "./helpers/identity-world";

beforeAll(() => configureJwt({ secret: "request-held-open-secret-at-least-32-chars", accessExpiresIn: "1h" }));

/** A request whose body stops before its last byte until `finish` is called. */
function heldOpen(app: Pick<Hono<HonoEnv>, "request">, method: string, path: string, token: string, body: unknown) {
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    let finish = () => undefined as void;
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(bytes.slice(0, -1));
            finish = () => {
                controller.enqueue(bytes.slice(-1));
                controller.close();
            };
        }
    });
    const init: RequestInit & { duplex: "half" } = {
        method,
        headers: { "Content-Type": "application/json", "Content-Length": String(bytes.length), Authorization: `Bearer ${token}` },
        body: stream,
        duplex: "half"
    };
    const answer = Promise.resolve(app.request(path, init));
    return {
        /** Long enough for everything the server does before it needs the rest. */
        waiting: () => new Promise(resolve => setTimeout(resolve, 50)),
        async finish() {
            finish();
            const res = await answer;
            const json = await res.json();
            return { status: res.status, code: json.error?.code };
        }
    };
}

const thiefsProvider = {
    id: "acme",
    schema: z.object({ code: z.string() }),
    verify: async () => ({ providerId: "thief-1", email: "thief@evil.test", emailVerified: true })
};

describe("a request held open while its session is ended", () => {
    const after: Record<string, (w: IdentityWorld, token: string) => Promise<{ method: string; path: string; body: unknown }>> = {
        "links no provider": async (w, token) => ({
            method: "POST",
            path: "/auth/link/acme",
            body: { code: "x", linkProof: (await w.call("POST", "/auth/link/acme/start", { password: MEMBER_PASSWORD }, token)).json.linkProof }
        }),
        "asks for no other address": async () => ({ method: "POST", path: "/auth/change-email", body: { newEmail: "thief@evil.test", password: MEMBER_PASSWORD } }),
        "adds no second factor": async () => ({ method: "POST", path: "/auth/mfa/enroll", body: { password: MEMBER_PASSWORD } }),
        "saves no profile": async () => ({ method: "PATCH", path: "/auth/me", body: { displayName: "thief" } })
    };

    it.each(Object.keys(after))("%s", async (name) => {
        const w = await identityWorld({ oauthProviders: [thiefsProvider] });
        const { tokens, user } = await w.member("owner@corp.com");
        const { method, path, body } = await after[name](w, tokens.accessToken);

        const held = heldOpen(w.app, method, path, tokens.accessToken, body);
        await held.waiting();
        expect((await w.call("DELETE", "/auth/sessions", undefined, tokens.accessToken)).status).toBe(200);

        expect(await held.finish()).toEqual({ status: 401, code: "SESSION_REVOKED" });
        expect(w.store.providersOf(user.uid)).toEqual([]);
        expect(w.store.factors).toEqual([]);
        expect(w.store.users.get(user.uid)?.displayName).toBeNull();
    });
});

describe("a request held open while its account is demoted", () => {
    it("gives no role back", async () => {
        const w = await identityWorld();
        const { tokens, user } = await w.member("former@corp.com");
        await w.store.repo().setUserRoles(user.uid, ["admin"]);

        const held = heldOpen(w.app, "PUT", `/admin/users/${user.uid}`, tokens.accessToken, { roles: ["admin"] });
        await held.waiting();
        expect((await w.asAdmin("PUT", `/admin/users/${user.uid}`, { roles: ["viewer"] })).status).toBe(200);

        expect((await held.finish()).status).toBe(403);
        expect(w.store.roles.get(user.uid)).toEqual(["viewer"]);
    });
});

describe("a request held open on the other doors, whichever adapter judges", () => {
    const notes = defineTable("notes", {
        columns: { id: col.serial().primaryKey(), body: col.text() },
        rls: [{ operation: "all", access: "authenticated" }]
    });

    it.each([
        ["the data API", "POST", "/api/data/notes", { body: "late" }],
        ["an admin surface", "PUT", "/api/admin/ui-config", { value: "late" }]
    ])("%s", async (_door, method, path, body) => {
        const accounts = new Map<string, AuthenticatedUser>([
            ["the-token", { uid: "a-1", email: "a@example.test", roles: ["admin"], isAdmin: true }]
        ]);
        const saved: unknown[] = [];
        const bootstrapper: BackendBootstrapper = {
            type: "fake",
            isDefault: true,
            initializeDriver: async () => ({
                driver: fakeDataDriver({ save: async (props) => { saved.push(props); return { id: 1 }; } }),
                tables: [],
                internals: {}
            })
        };
        const app = new Hono<HonoEnv>();
        await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [notes],
            bootstrappers: [bootstrapper],
            cronPersistence: false,
            auth: createCustomAuthAdapter({
                verifyRequest: async (request: Request) => accounts.get(request.headers.get("authorization")?.slice("Bearer ".length) ?? "") ?? null
            })
        });

        const held = heldOpen(app, method, path, "the-token", body);
        await held.waiting();
        accounts.clear();

        expect((await held.finish()).status).toBe(401);
        expect(saved).toEqual([]);
    });
});
