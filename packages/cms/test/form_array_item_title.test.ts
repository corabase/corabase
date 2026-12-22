import { describe, expect, it } from "@jest/globals";
import { arrayItemTitle } from "../src/form/array_item_title";

describe("the title of an unnamed item of a list of objects", () => {
    it("is its position, not its path in the form", () => {
        expect(arrayItemTitle("ingredients.0")).toBe("#1");
        expect(arrayItemTitle("steps.2.photos.10")).toBe("#11");
    });

    it("is the key of a field that is not an item", () => {
        expect(arrayItemTitle("address")).toBe("address");
    });
});
