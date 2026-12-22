import { describe, expect, it } from "@jest/globals";
import { unknownFilterField } from "../src/collections/unknown-field";

describe("a filter on a field called `search`", () => {
    it("points to the parameter that searches", () => {
        expect(unknownFilterField("search", "recipes", ["title"]).message)
            .toBe("Unknown filter field 'search' on table 'recipes'. Valid fields: title. To search the table's text, use `searchString`");
        expect(unknownFilterField("q", "recipes", []).message).toContain("`searchString`");
    });

    it("adds nothing for any other name", () => {
        expect(unknownFilterField("titel", "recipes", ["title"]).message).not.toContain("searchString");
    });
});
