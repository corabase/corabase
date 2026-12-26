/**
 * @jest-environment jsdom
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { TableCustomizationOptions } from "@corabase/cms-types";
import { customizeTable } from "../../src/tables/customize_table";

/**
 * A mistake in `customizeTable` throws while the app's modules load. The page
 * stayed white, with the reason in the console; Vite's dev server has an
 * overlay for such errors, and it is told.
 */

const mistake: TableCustomizationOptions = JSON.parse(`{ "defaultViewMod": "table" }`);

afterEach(() => { document.body.innerHTML = ""; });

describe("a mistake in customizeTable", () => {
    it("throws, and touches no page that has no dev overlay", () => {
        expect(() => customizeTable("posts", mistake)).toThrow(/unknown option/);
        expect(document.body.childElementCount).toBe(0);
    });

    it("is shown on the page of the dev server", () => {
        customElements.define("vite-error-overlay", class extends HTMLElement {
            constructor(error: Error) {
                super();
                this.textContent = error.message;
            }
        });
        expect(() => customizeTable("posts", mistake)).toThrow(/unknown option/);
        expect(document.body.textContent).toContain("defaultViewMod");
        document.body.innerHTML = "";
        customizeTable("posts", { defaultViewMode: "table" });
        expect(document.body.childElementCount).toBe(0);
    });
});
