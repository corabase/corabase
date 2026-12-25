import { describe, expect, it } from "@jest/globals";
import { lastUseIsDue } from "../src/auth/api-keys/api-key-middleware";

/** Which uses of an API key are written down: one a minute, held for no key longer than that. */
describe("the last use of an API key", () => {
    it("is recorded once a minute for each key", () => {
        const touched = new Map<string, number>();
        const due = [0, 1, 59_999, 60_000, 60_001, 119_999, 120_000].map((at) => lastUseIsDue(touched, "a", 1e12 + at));
        expect(due).toEqual([true, false, false, true, false, false, true]);
        expect(lastUseIsDue(touched, "b", 1e12 + 120_001)).toBe(true);
    });

    it("is remembered for the keys of the last minute, not for every key there was", () => {
        const touched = new Map<string, number>();
        for (let i = 0; i < 5_000; i++) lastUseIsDue(touched, `key-${i}`, 1e12 + i * 1_000);
        expect(touched.size).toBe(60);
        // One used all along is at the back again, and holds nothing older up.
        for (let i = 0; i < 300; i++) for (const key of ["busy", `late-${i}`]) lastUseIsDue(touched, key, 2e12 + i * 1_000);
        expect(touched.size).toBeLessThanOrEqual(61);
        expect(lastUseIsDue(touched, "late-299", 2e12 + 299_500)).toBe(false);
    });
});
