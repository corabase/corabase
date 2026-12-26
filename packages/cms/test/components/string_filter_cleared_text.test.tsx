/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import type { EnumValueConfig } from "@corabase/cms-types";

/**
 * What a filter value typed by hand turns into.
 *
 * Text typed and then deleted is no filter: emitted as `["==", ""]`, the
 * column filtered for empty strings, and the table emptied behind a value
 * field that looked blank. A number enum's ids are read as numbers, a
 * fraction included: `parseInt("1.5")` filtered for `1`.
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

import { StringNumberFilterField } from "../../src/components/SelectableTable/filters/StringNumberFilterField";

beforeAll(() => {
    Object.assign(Element.prototype, {
        hasPointerCapture: () => false,
        setPointerCapture: () => undefined,
        releasePointerCapture: () => undefined,
        scrollIntoView: () => undefined
    });
});

describe("StringNumberFilterField — typed values", () => {

    it("clears the filter when the typed text is deleted", () => {
        const setValue = jest.fn();
        render(<StringNumberFilterField name="name" type="string" value={["==", "Bob"]} setValue={setValue}/>);
        const input = screen.getByLabelText("name filter value");
        fireEvent.change(input, { target: { value: "Bo" } });
        expect(setValue).toHaveBeenLastCalledWith(["==", "Bo"]);
        fireEvent.change(input, { target: { value: "" } });
        expect(setValue).toHaveBeenLastCalledWith(undefined);
    });

    it("keeps the filter and says so when what is typed is no number", () => {
        const setValue = jest.fn();
        render(<StringNumberFilterField name="price" type="number" value={["==", 12]} setValue={setValue}/>);
        const input = screen.getByLabelText<HTMLInputElement>("price filter value");
        // As a browser hands over `12e`, and Firefox `1,5`.
        Object.defineProperty(input, "validity", { value: { badInput: true }, configurable: true });
        fireEvent.input(input, { target: { value: "" } });
        fireEvent.blur(input);
        expect(setValue).not.toHaveBeenCalled();
        expect(screen.getByRole("alert").textContent).toBe("Must be a number");
        expect(input.getAttribute("aria-invalid")).toBe("true");
    });

    it("keeps a decimal's zeros while it is typed", () => {
        const setValue = jest.fn();
        render(<StringNumberFilterField name="price" type="number" value={["==", 2]} setValue={setValue}/>);
        const input = screen.getByLabelText<HTMLInputElement>("price filter value");
        for (const typed of ["1", "1.0", "1.05"]) {
            fireEvent.change(input, { target: { value: typed } });
            expect(input.value).toBe(typed);
        }
        expect(setValue).toHaveBeenLastCalledWith(["==", 1.05]);
    });

    it("reads a fractional number enum id whole", () => {
        const ratings: EnumValueConfig[] = [
            { id: 1, label: "One" },
            { id: 1.5, label: "One and a half" }
        ];
        const setValue = jest.fn();
        render(<StringNumberFilterField name="rating" type="number" enumValues={ratings} value={["==", 1]} setValue={setValue}/>);
        // The value select is the second combobox, after the operator.
        const valueSelect = screen.getAllByRole("combobox")[1];
        fireEvent.click(valueSelect);
        fireEvent.keyDown(valueSelect, { key: "Enter" });
        fireEvent.click(screen.getByRole("option", { name: "One and a half" }));
        expect(setValue).toHaveBeenLastCalledWith(["==", 1.5]);
    });

    it("filters by an integer past 2^53 by the digits typed, not by its neighbour", () => {
        const setValue = jest.fn();
        render(<StringNumberFilterField name="id" type="number" value={["==", 2]} setValue={setValue}/>);
        const input = screen.getByLabelText<HTMLInputElement>("id filter value");
        fireEvent.change(input, { target: { value: "9007199254740993" } });
        expect(setValue).toHaveBeenLastCalledWith(["==", "9007199254740993"]);
        expect(input.value).toBe("9007199254740993");
    });
});
