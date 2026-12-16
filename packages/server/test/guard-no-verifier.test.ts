/**
 * The guards where nothing can verify a token.
 *
 * On a route no auth middleware resolved, `requireAuth`, `requireAdmin`,
 * `requireRole` and `requireScope` (one implementation, exported from both
 * `@corabase/server` and `@corabase/server/functions`) ask the verifier the
 * server installs. Where it cannot verify anything (no backend on the request
 * and no process default with a signing key), or where none is installed (a
 * host that runs only the `/functions` bundle), they answer 500
 * `AUTH_MIDDLEWARE_MISSING`: a wiring problem, not the caller's token.
 *
 * Its own file because the process default JWT is process state:
 * `guard-pairs-pinned.test.ts` configures one.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { Hono, type MiddlewareHandler } from "hono";
import type { HonoEnv } from "../src/index";
import { requireAuth, requireAdmin, requireScope } from "../src/index";
import { requireRole } from "../src/functions";
import { callerVerifier, installCallerVerifier } from "../src/functions/caller-verifier";
import { isJwtConfigured } from "../src/auth/jwt";
import { fakeDataDriver } from "./helpers/server-b-fakes";

const installed = callerVerifier();
afterEach(() => installCallerVerifier(installed));

const GUARDS: [string, MiddlewareHandler<HonoEnv>][] = [
    ["requireAuth", requireAuth],
    ["requireAdmin", requireAdmin],
    ["requireRole", requireRole("admin")],
    ["requireScope", requireScope("users:read")]
];

async function request(guard: MiddlewareHandler<HonoEnv>, kind: "none" | "token" | "resolved" | "anonymous") {
    const app = new Hono<HonoEnv>();
    app.use("/*", async (c, next) => {
        if (kind === "resolved") c.set("user", { uid: "u-admin", roles: ["admin"] });
        if (kind === "anonymous") c.set("driver", fakeDataDriver());
        return next();
    });
    app.get("/", guard, (c) => c.json({ ok: true }));
    const res = await app.request("/", kind === "token" ? { headers: { authorization: "Bearer some.jwt.token" } } : {});
    if (res.status === 200) return [200];
    return [res.status, (await res.json() as { error?: { code?: string } }).error?.code];
}

describe.each(["installed, with no signing key configured", "not installed"])("the verifier %s", (state) => {
    it("is the state this test means", () => {
        if (state === "not installed") installCallerVerifier(undefined);
        expect(isJwtConfigured()).toBe(false);
        expect(callerVerifier() === undefined).toBe(state === "not installed");
    });

    it.each(GUARDS)("%s answers 500 AUTH_MIDDLEWARE_MISSING when nothing resolved the caller", async (_name, guard) => {
        if (state === "not installed") installCallerVerifier(undefined);
        expect(await request(guard, "none")).toEqual([500, "AUTH_MIDDLEWARE_MISSING"]);
        expect(await request(guard, "token")).toEqual([500, "AUTH_MIDDLEWARE_MISSING"]);
    });

    it.each(GUARDS)("%s still judges a caller a middleware resolved", async (_name, guard) => {
        if (state === "not installed") installCallerVerifier(undefined);
        expect(await request(guard, "resolved")).toEqual([200]);
        expect(await request(guard, "anonymous")).toEqual([401, "UNAUTHORIZED"]);
    });
});
