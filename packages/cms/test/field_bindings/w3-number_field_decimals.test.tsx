/**
 * @jest-environment jsdom
 */
/**
 * A number field keeps the text being typed while it still reads as the same
 * number.
 *
 * The input is controlled by the stored number. Handed back to the input as a
 * string, it is compared with the typed text as a string: `"1.0"` is not
 * `"1"`, so React rewrote the box to `"1"` the moment the zero was typed, and
 * `1.05` or `0.05` could not be entered one keystroke at a time — the next
 * digit landed after `1` and made `15`.
 */
import React, { useState } from "react";
import { describe, expect, it } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import type { NumberProperty, StringProperty } from "@corabase/cms-types";
import { CorabaseI18nProvider } from "@corabase/app";
import { TextFieldBinding } from "../../src/form/field_bindings/TextFieldBinding";
import type { FieldProps } from "../../src/types/fields";
import { fakeFieldProps, fakeFormContext } from "../helpers/fakes";

const property: NumberProperty = { type: "number", name: "Price" };

function Harness({ onValue, initial = null }: { onValue: (value: string | number | null) => void; initial?: string | number | null }) {
    const [value, setValue] = useState<string | number | null>(initial);
    const props = fakeFieldProps<NumberProperty | StringProperty>(property, {
        propertyKey: "price",
        value,
        setValue: (next: string | number | null) => {
            // Text only for an integer a number cannot hold.
            if (typeof next === "string" && Number.isSafeInteger(Number(next))) throw new Error(`A number field wrote the text "${next}"`);
            onValue(next);
            setValue(next);
        },
        includeDescription: false,
        showError: false,
        isSubmitting: false,
        partOfArray: false,
        minimalistView: false,
        autoFocus: false,
        hideLabel: true,
        disabled: false,
        setFieldValue: () => undefined,
        context: fakeFormContext<Record<string, unknown>>({ price: initial })
    });
    return <TextFieldBinding {...props}/>;
}

describe("number field typing", () => {
    it("keeps a trailing decimal zero while the number is typed", () => {
        const written: Array<string | number | null> = [];
        render(<CorabaseI18nProvider locale="en">
            <Harness onValue={(v) => written.push(v)}/>
        </CorabaseI18nProvider>);
        const input = screen.getByLabelText("Price") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "0" } });
        fireEvent.change(input, { target: { value: "0.0" } });
        expect(input.value).toBe("0.0");
        fireEvent.change(input, { target: { value: "0.05" } });
        expect(input.value).toBe("0.05");
        expect(written[written.length - 1]).toBe(0.05);

        fireEvent.change(input, { target: { value: "1.50" } });
        expect(input.value).toBe("1.50");
        expect(written[written.length - 1]).toBe(1.5);
    });

    it("writes 0 for a typed zero and null for an emptied box", () => {
        const written: Array<string | number | null> = [];
        render(<CorabaseI18nProvider locale="en">
            <Harness onValue={(v) => written.push(v)}/>
        </CorabaseI18nProvider>);
        const input = screen.getByLabelText("Price") as HTMLInputElement;
        fireEvent.change(input, { target: { value: "0" } });
        expect(written[written.length - 1]).toBe(0);
        fireEvent.change(input, { target: { value: "" } });
        expect(written[written.length - 1]).toBeNull();
        expect(input.value).toBe("");
    });

    it("shows an integer past 2^53 and writes the one typed, digit for digit", () => {
        const written: Array<string | number | null> = [];
        render(<CorabaseI18nProvider locale="en">
            <Harness initial="9007199254740993" onValue={(v) => written.push(v)}/>
        </CorabaseI18nProvider>);
        const input = screen.getByLabelText("Price") as HTMLInputElement;
        expect(input.value).toBe("9007199254740993");

        fireEvent.change(input, { target: { value: "9007199254740995" } });
        expect(input.value).toBe("9007199254740995");
        fireEvent.change(input, { target: { value: "12" } });
        expect(written).toEqual(["9007199254740995", 12]);
    });

    // A numeric past 2^53 arrives rounded. The digits typed back are the text
    // the person saw, not an edit: written as text they stored the rounding.
    it("writes the stored number back when its own text is typed again", () => {
        const stored = 1234567890123456800;
        const written: Array<string | number | null> = [];
        render(<CorabaseI18nProvider locale="en">
            <Harness initial={stored} onValue={(v) => written.push(v)}/>
        </CorabaseI18nProvider>);
        const input = screen.getByLabelText("Price") as HTMLInputElement;
        fireEvent.change(input, { target: { value: "12" } });
        fireEvent.change(input, { target: { value: String(stored) } });
        expect(written).toEqual([12, stored]);
    });
});
