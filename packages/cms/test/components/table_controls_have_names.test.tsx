/**
 * @jest-environment jsdom
 */
import React from "react";
import type { Property } from "@corabase/cms-types";
import { describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { getTableBindingForProperty } from "../../src/components/CollectionTableBinding/table_bindings";

/** The control in a table's cell says what it edits: a table of switches was read as "switch, on" for every column. */

const cases: [string, Property, unknown, string][] = [
    ["a switch", { type: "boolean", name: "Featured" }, true, "switch"],
    ["a text", { type: "string", name: "Subtitle" }, "Old", "textbox"],
    ["a number", { type: "number", name: "Price" }, 3, "textbox"]
];

describe("the control in a table cell", () => {
    it.each(cases)("%s is named after its column", (_kind, property, value, role) => {
        const Cell = getTableBindingForProperty(property, true)!.Component;
        render(<Cell
            propertyKey="field"
            property={property}
            disabled={false}
            selected={true}
            size="m"
            align="left"
            entity={{ id: "1", path: "posts", values: { field: value } }}
            path="posts"
            internalValue={value}
            updateValue={() => undefined}/>);
        expect(screen.getByRole(role, { name: property.name })).toBeTruthy();
    });
});
