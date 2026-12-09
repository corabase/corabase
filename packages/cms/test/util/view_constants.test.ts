import { describe, expect, it } from "@jest/globals";
import {
    HISTORY_TAB_VALUE,
    JSON_TAB_VALUE,
    LEGACY_HISTORY_TAB_VALUE,
    MAIN_TAB_VALUE,
    tabOfSelectedView,
    tabOfUrlSegment
} from "../../src/util/view_constants";

/**
 * The history tab was `__rebase_history` before the rename to Corabase. The
 * old value is data in three places a project wrote it: an address, an
 * `entityViews` entry, and a `defaultSelectedView`. Each reads as the current
 * tab; these are the literals, so a rename that rewrites one fails here.
 */
describe("the history tab's value across the rename", () => {

    it("is __corabase_history, and was __rebase_history", () => {
        expect(HISTORY_TAB_VALUE).toBe("__corabase_history");
        expect(LEGACY_HISTORY_TAB_VALUE).toBe("__rebase_history");
    });

    it("an address segment naming the old value opens the current tab", () => {
        expect(tabOfUrlSegment("__rebase_history")).toBe("__corabase_history");
        expect(tabOfUrlSegment("__corabase_history")).toBe("__corabase_history");
        expect(tabOfUrlSegment("activity")).toBe("activity");
    });

    it("a selected view naming the old value opens the current tab", () => {
        expect(tabOfSelectedView("__rebase_history")).toBe("__corabase_history");
        expect(tabOfSelectedView("__corabase_history")).toBe("__corabase_history");
    });

    it("every other selected view is left as it is, and none stays none", () => {
        expect(tabOfSelectedView(undefined)).toBeUndefined();
        expect(tabOfSelectedView("activity")).toBe("activity");
        expect(tabOfSelectedView("edit")).toBe("edit");
        expect(tabOfSelectedView(JSON_TAB_VALUE)).toBe(JSON_TAB_VALUE);
        expect(tabOfSelectedView(MAIN_TAB_VALUE)).toBe(MAIN_TAB_VALUE);
    });
});
