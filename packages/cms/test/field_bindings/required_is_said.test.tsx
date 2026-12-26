/**
 * @jest-environment jsdom
 */
import React from "react";
import type { NumberProperty, StringProperty } from "@corabase/cms-types";
import { expect, it } from "@jest/globals";
import { render } from "@testing-library/react";

import { TextFieldBinding } from "../../src/form/field_bindings/TextFieldBinding";
import { fakeFormContext } from "../helpers/fakes";
import { InEnglish } from "../helpers/english";

/**
 * A star beside the label says a field is required, and the star is left out
 * of the field's name: a screen reader learned of it from the refused save.
 */
const required = { validation: { required: true } };
const text: StringProperty = { type: "string", name: "Title" };
const multiline: StringProperty = { type: "string", name: "Summary", admin: { multiline: true } };
const number: NumberProperty = { type: "number", name: "Price" };

it.each([
    ["a text field", text],
    ["a multiline text field", multiline],
    ["a number field", number]
])("%s says that it is required, and only then", (_name, property) => {
    for (const [given, said] of [[{ ...property, ...required }, "true"], [property, null]] as const) {
        const { container, unmount } = render(<TextFieldBinding
            propertyKey="field" value={null} setValue={() => undefined} setFieldValue={() => undefined}
            error={undefined} showError={false} disabled={false} autoFocus={false} touched={false} hideLabel
            includeDescription={false} isSubmitting={false} partOfArray={false} context={fakeFormContext({})}
            property={given}/>, { wrapper: InEnglish });
        expect(container.querySelector("input, textarea:not([aria-hidden])")?.getAttribute("aria-required")).toBe(said);
        unmount();
    }
});
