/**
 * @jest-environment jsdom
 */
import React from "react";
import type { BinaryProperty, GeopointProperty, NumberProperty, StringProperty } from "@corabase/cms-types";
import { describe, expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

import { TextFieldBinding } from "../../src/form/field_bindings/TextFieldBinding";
import { GeopointFieldBinding } from "../../src/form/field_bindings/GeopointFieldBinding";
import { BinaryFieldBinding } from "../../src/form/field_bindings/BinaryFieldBinding";
import { fakeFormContext } from "../helpers/fakes";
import { InEnglish } from "../helpers/english";

/**
 * The error under a field is read with the field.
 *
 * It was text below the input and nothing tied the two: focused after a save
 * that was refused, the input said its name and no more. A multiline one did
 * not even say it was invalid.
 */
const props = {
    propertyKey: "field",
    value: null,
    setValue: () => undefined,
    setFieldValue: () => undefined,
    error: "Is required",
    showError: true,
    disabled: false,
    autoFocus: false,
    touched: true,
    includeDescription: false,
    isSubmitting: false,
    partOfArray: false,
    context: fakeFormContext({})
};
const text: StringProperty = { type: "string", name: "Title" };
const multiline: StringProperty = { type: "string", name: "Summary", admin: { multiline: true } };
const number: NumberProperty = { type: "number", name: "Price" };
const place: GeopointProperty = { type: "geopoint", name: "Place" };
const bytes: BinaryProperty = { type: "binary", name: "Bytes" };

/** What a screen reader reads after the name of an input it lands on. */
function description(input: HTMLElement): string | null | undefined {
    const id = input.getAttribute("aria-describedby");
    return id === null ? null : document.getElementById(id)?.textContent;
}

describe("the error of a field", () => {
    it.each([
        ["a text field", text],
        ["a multiline text field", multiline],
        ["a number field", number]
    ])("is read with %s", (_name, property) => {
        const { container } = render(<TextFieldBinding {...props} property={property}/>, { wrapper: InEnglish });
        const input = container.querySelector<HTMLElement>("input, textarea:not([aria-hidden])");
        if (!input) throw new Error("no input");
        expect(input.getAttribute("aria-invalid")).toBe("true");
        expect(description(input)).toBe("Is required");
    });

    it("is not named while there is none", () => {
        render(<TextFieldBinding {...props} error={undefined} showError={false} property={text}/>, { wrapper: InEnglish });
        const input = screen.getByRole("textbox");
        expect(input.getAttribute("aria-describedby")).toBeNull();
        expect(input.getAttribute("aria-invalid")).toBeNull();
    });

    it("is read with the coordinate it is about", () => {
        render(<GeopointFieldBinding {...props} error={undefined} showError={false} property={place}/>, { wrapper: InEnglish });
        fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "95" } });
        expect(description(screen.getByLabelText("Latitude"))).toMatch(/Latitude/);
        expect(description(screen.getByLabelText("Longitude"))).toBeNull();
    });

    it("is read with a value that is no base64", () => {
        render(<BinaryFieldBinding {...props} error={undefined} showError={false} property={bytes}/>, { wrapper: InEnglish });
        fireEvent.click(screen.getAllByRole("button")[0]);
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "not base64!" } });
        expect(description(screen.getByRole("textbox"))).toBeTruthy();
    });
});
