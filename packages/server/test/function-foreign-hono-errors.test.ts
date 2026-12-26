import { describe, expect, it, jest } from "@jest/globals";
import { createServer } from "node:http";
import type { BackendBootstrapper, InitializedDriver } from "@corabase/types";
import { Hono, type ErrorHandler } from "hono";

import { createCustomAuthAdapter } from "../src/auth/custom-auth-adapter";
import { ApiError, errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { defineFunction } from "../src/functions/define-function";
import { createFunctionRoutes } from "../src/functions/function-routes";
import { initializeCorabaseBackend } from "../src/init";
import { fakeDataDriver } from "./helpers/server-a-fakes";

/**
 * A function built with another copy of `hono` than the server's — a linked
 * checkout, an install pnpm could not dedupe — lost what it threw.
 *
 * `route()` gives a sub-app its own error handling when it has set any, and
 * tells by comparing its handler with the default of *this* copy of hono. The
 * default of another copy is a different function, so it was taken for the
 * author's: `throw new ApiError(409, …)` was answered by it, as a 500 in plain
 * text, and never reached the server's error handler.
 */
function foreignHono(): typeof Hono {
    let Foreign: typeof Hono | undefined;
    jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- a second evaluation of the module is the point
        Foreign = require("hono").Hono;
    });
    if (!Foreign || Foreign === Hono) throw new Error("expected a second copy of hono");
    return Foreign;
}

function serve(app: Hono<HonoEnv>): Hono<HonoEnv> {
    const root = new Hono<HonoEnv>();
    root.onError(errorHandler);
    root.route("/", createFunctionRoutes([{ name: "pay", app }]));
    return root;
}

/** One handler for every instance that sets it. */
const teapot: ErrorHandler<HonoEnv> = (error, c) => c.json({ mine: error.message }, 418);

describe.each([
    ["the server's copy of hono", () => Hono],
    ["another copy of hono", foreignHono]
])("a function built with %s", (_label, copy) => {
    it("answers the status it threw", async () => {
        const Copy = copy();
        const app = new Copy<HonoEnv>();
        app.get("/", () => { throw new ApiError(409, "ALREADY_PAID", "Already paid"); });

        const res = await serve(app).request("/pay");

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ error: { code: "ALREADY_PAID", message: "Already paid" } });
    });

    it("answers the status an app it mounts itself threw", async () => {
        const Copy = copy();
        const inner = new Copy<HonoEnv>();
        inner.get("/", () => { throw new ApiError(409, "ALREADY_PAID", "Already paid"); });
        const app = new Copy<HonoEnv>();
        app.route("/inner", inner);

        expect((await serve(app).request("/pay/inner")).status).toBe(409);
    });

    it("answers the status it threw, returned from defineFunction with a timeout", async () => {
        const Copy = copy();
        const app = new Copy<HonoEnv>();
        app.get("/", () => { throw new ApiError(409, "ALREADY_PAID", "Already paid"); });

        const res = await serve(defineFunction(() => app, { timeoutMs: 5000 })).request("/pay");

        expect(res.status).toBe(409);
    });

    it("keeps the onError a subclass of Hono sets", async () => {
        const Copy = copy();
        class App extends Copy<HonoEnv> {
            constructor() {
                super();
                this.onError(teapot);
            }
        }
        const app = new App();
        app.get("/", () => { throw new ApiError(409, "ALREADY_PAID", "Already paid"); });

        expect((await serve(app).request("/pay")).status).toBe(418);
    });

    it("keeps its own onError", async () => {
        const Copy = copy();
        const app = new Copy<HonoEnv>();
        app.onError((error, c) => c.json({ mine: error.message }, 418));
        app.get("/", () => { throw new ApiError(409, "ALREADY_PAID", "Already paid"); });

        const res = await serve(app).request("/pay");

        expect(res.status).toBe(418);
        expect(await res.json()).toEqual({ mine: "Already paid" });
    });

    it("keeps its middleware, methods and parameters", async () => {
        const Copy = copy();
        const app = new Copy<HonoEnv>();
        app.use("/*", async (c, next) => {
            await next();
            c.header("x-mine", "yes");
        });
        app.post("/items/:id", (c) => c.text(c.req.param("id")));

        const res = await serve(app).request("/pay/items/7", { method: "POST" });

        expect(await res.text()).toBe("7");
        expect(res.headers.get("x-mine")).toBe("yes");
        expect((await serve(app).request("/pay/items/7")).status).toBe(404);
    });
});

describe.each([
    ["the server's copy of hono", () => Hono],
    ["another copy of hono", foreignHono]
])("an auth adapter whose routes are built with %s", (_label, copy) => {
    const bootstrapper: BackendBootstrapper = {
        type: "fake",
        isDefault: true,
        async initializeDriver(): Promise<InitializedDriver> {
            return { driver: fakeDataDriver({}), tables: [], internals: {} };
        }
    };

    it("answers the status they threw", async () => {
        const Copy = copy();
        const routes = new Copy<HonoEnv>();
        routes.post("/login", () => { throw new ApiError(423, "ACCOUNT_LOCKED", "Locked"); });
        const app = new Hono<HonoEnv>();
        await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [],
            bootstrappers: [bootstrapper],
            cronPersistence: false,
            auth: { ...createCustomAuthAdapter({ verifyRequest: async () => null }), createAuthRoutes: () => routes }
        });

        const res = await app.request("/api/auth/login", { method: "POST" });

        expect(res.status).toBe(423);
        expect(await res.json()).toMatchObject({ error: { code: "ACCOUNT_LOCKED" } });
    });
});
