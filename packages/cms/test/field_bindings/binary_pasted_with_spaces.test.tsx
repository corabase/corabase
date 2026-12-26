/**
 * @jest-environment jsdom
 */
import React from "react";
import type { BinaryProperty } from "@corabase/cms-types";
import { expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

import { BinaryFieldBinding } from "../../src/form/field_bindings/BinaryFieldBinding";
import { fakeFormContext } from "../helpers/fakes";
import { InEnglish } from "../helpers/english";

/** The form calls base64 with spaces in it valid; the API takes line breaks and no spaces. */
it("sends pasted base64 without the spaces it came with", () => {
    const property: BinaryProperty = { type: "binary", name: "Bytes" };
    const sent: unknown[] = [];
    render(<BinaryFieldBinding
        propertyKey="field" value={null} setValue={value => sent.push(value)} setFieldValue={() => undefined}
        showError={false} disabled={false} autoFocus={false} touched={false} includeDescription={false}
        isSubmitting={false} partOfArray={false} context={fakeFormContext({})} property={property}/>, { wrapper: InEnglish });
    fireEvent.click(screen.getByRole("button"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: " aGVs bG8=\n" } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: " " } });
    expect(sent).toEqual(["aGVsbG8=", null]);
});
