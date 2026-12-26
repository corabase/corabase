/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import type { NumberProperty } from "@corabase/cms-types";
import { getTableBindingForProperty } from "../../src/components/CollectionTableBinding/table_bindings";

/**
 * The keyboard a phone opens over a number cell. It was the one with letters.
 * An iPhone's number keyboards have no minus: they are asked for only where a
 * negative value is refused anyway.
 */
function keyboardOf(validation: NumberProperty["validation"]) {
    const property: NumberProperty = { type: "number", name: "Stock", validation };
    const Cell = getTableBindingForProperty(property, true)!.Component;
    render(<Cell propertyKey="stock" property={property} internalValue={3} updateValue={() => undefined}
        disabled={false} selected size="m" align="right" path="items" entity={{ id: "1", path: "items", values: {} }}/>);
    return screen.getByRole("textbox", { name: "Stock" }).getAttribute("inputmode");
}

describe("the keyboard of a number cell on a phone", () => {
    it.each<[string | null, NumberProperty["validation"]]>([
        ["numeric", { min: 0, integer: true }],
        ["numeric", { positive: true, integer: true }],
        ["decimal", { min: 0 }],
        ["decimal", { moreThan: 0 }],
        ["decimal", { positive: true }],
        [null, undefined],
        [null, { integer: true }],
        [null, { min: -5 }],
        [null, { max: 10 }]
    ])("is %s for %j", (keyboard, validation) => {
        expect(keyboardOf(validation)).toBe(keyboard);
    });
});
