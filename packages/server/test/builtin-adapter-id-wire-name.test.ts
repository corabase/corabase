import { describe, it, expect } from "@jest/globals";
import { createBuiltinAuthAdapter, isBuiltinAuthAdapterId } from "../src/auth/builtin-auth-adapter";
import { partialAuthRepository } from "./helpers/server-a-g3-auth-repository";

/**
 * The built-in adapter's `id` is a wire name between the image and the bundle.
 *
 * The runtime image supplies `@corabase/server`; the bundle brings the
 * Postgres driver it was built with. The 0.40.x and 0.41.x drivers decide how
 * the socket re-checks a session by comparing the id to a literal
 * (`websocket.ts`: `authAdapter.id === "rebase-builtin"`). When the image
 * reported `corabase-builtin`, such a driver took the generic `verifyToken`
 * branch: a revoked session or disabled account was still refused, but without
 * the `SESSION_REVOKED` / `ACCOUNT_DISABLED` code the SDK signs the user out on.
 */

/** The literal every published driver up to 0.41.x compares the id against. */
const PUBLISHED_DRIVER_LITERAL = "rebase-builtin";

describe("the built-in auth adapter's id", () => {
    it("is the value a 0.40/0.41 driver compares by literal", () => {
        const adapter = createBuiltinAuthAdapter({ authRepository: partialAuthRepository({}) });
        // What the v0.41.0 driver's socket evaluates.
        const builtIn = adapter.id === PUBLISHED_DRIVER_LITERAL;
        expect(builtIn).toBe(true);
    });

    it("is recognised under either spelling by the server's own check", () => {
        const adapter = createBuiltinAuthAdapter({ authRepository: partialAuthRepository({}) });
        expect(isBuiltinAuthAdapterId(adapter.id)).toBe(true);
        expect(isBuiltinAuthAdapterId("rebase-builtin")).toBe(true);
        expect(isBuiltinAuthAdapterId("corabase-builtin")).toBe(true);
        expect(isBuiltinAuthAdapterId("clerk")).toBe(false);
    });
});
