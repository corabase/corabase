/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * The default an import gives a number column. It was the text typed, `"12"`,
 * which a number inside a JSON column kept as text; and a text that is no
 * number was no default at all, with the text still on the screen.
 */

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useTranslation: () => jest.requireActual<typeof import("../helpers/english")>("../helpers/english").english
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { DefaultValuesField } from "../../src/data_import/components/DefaultValuesField";

it("is a number, and a text that is none is refused", () => {
    const changed = jest.fn();
    const Field = () => {
        const [value, setValue] = useState<unknown>(undefined);
        return <DefaultValuesField property={{ type: "number", name: "Price" }} defaultValue={value}
            onValueChange={(next: unknown) => { changed(next); setValue(next); }}/>;
    };
    render(<Field/>);
    const input = screen.getByLabelText<HTMLInputElement>("Default value: Price");
    for (const typed of ["1", "1.0", "1.05"]) {
        fireEvent.change(input, { target: { value: typed } });
        expect(input.value).toBe(typed);
    }
    expect(changed).toHaveBeenLastCalledWith(1.05);

    changed.mockClear();
    Object.defineProperty(input, "validity", { value: { badInput: true }, configurable: true });
    fireEvent.input(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Must be a number");
});
