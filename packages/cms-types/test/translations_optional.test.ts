import type { CorabaseTranslations } from "../src/types/translations";

/**
 * An app that brings a whole language writes an object typed
 * `CorabaseTranslations`. A key required by a later release stops that app's
 * build, though the panel shows the English text for a missing one: a key
 * added after 0.43 is optional. `tsconfig.tests.json` reads this file.
 */
describe("a language written for 0.43", () => {
    it("still is one, without the texts that came later", () => {
        const later: Pick<CorabaseTranslations, "saved_app_left"> = {};
        expect(later.saved_app_left).toBeUndefined();
    });
});
