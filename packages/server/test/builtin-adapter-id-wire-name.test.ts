import { describe, it, expect } from "@jest/globals";
import { BUILTIN_AUTH_ADAPTER_ID, createBuiltinAuthAdapter, isBuiltinAuthAdapterId } from "../src/auth/builtin-auth-adapter";
import { partialAuthRepository } from "./helpers/server-a-g3-auth-repository";

/**
 * The built-in adapter's `id` is a wire name between the image and the bundle.
 *
 * The 0.40.x and 0.41.x drivers compared it to `"rebase-builtin"`; no
 * supported bundle carries one any more, so the adapter reports
 * `corabase-builtin`. Every reader still takes both spellings.
 */
describe("the built-in auth adapter's id", () => {
    it("is reported under the Corabase name", () => {
        const adapter = createBuiltinAuthAdapter({ authRepository: partialAuthRepository({}) });
        expect(adapter.id).toBe(BUILTIN_AUTH_ADAPTER_ID);
        expect(adapter.id).toBe("corabase-builtin");
    });

    it("is recognised under either spelling by the server's own check", () => {
        const adapter = createBuiltinAuthAdapter({ authRepository: partialAuthRepository({}) });
        expect(isBuiltinAuthAdapterId(adapter.id)).toBe(true);
        expect(isBuiltinAuthAdapterId("rebase-builtin")).toBe(true);
        expect(isBuiltinAuthAdapterId("corabase-builtin")).toBe(true);
        expect(isBuiltinAuthAdapterId("clerk")).toBe(false);
    });
});
