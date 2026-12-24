/**
 * @jest-environment jsdom
 */
import type { Property } from "@corabase/cms-types";
import { describe, expect, it } from "@jest/globals";
import { getTableBindingForProperty } from "../../src/components/CollectionTableBinding/table_bindings";

/**
 * Selecting a cell keeps the editor that is drawn in it.
 *
 * The bindings of a switch, a file and a reference made a new component on each
 * call, and the cell asks again when it is selected: React replaced the editor.
 * The press that selected a cell took the switch away from under the click, so
 * the first click on a switch changed nothing.
 */
const cases: [string, Property][] = [
    ["a switch", { type: "boolean", name: "Featured" }],
    ["a file", { type: "string", name: "Photo", storage: { storagePath: "photos" } }],
    ["a reference", { type: "reference", name: "Author", path: "authors" }],
    ["a list of references", { type: "array", name: "Authors", of: { type: "reference", name: "Author", path: "authors" } }]
];

describe("the editor in a table cell", () => {
    it.each(cases)("%s is the same component at rest and selected", (_kind, property) => {
        const atRest = getTableBindingForProperty(property, false)?.Component;
        const selected = getTableBindingForProperty(property, true)?.Component;
        expect(atRest).toBeDefined();
        expect(selected).toBe(atRest);
    });
});
