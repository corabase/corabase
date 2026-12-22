/**
 * A select cell shows its option's label, and nothing for a missing value.
 */
import React from "react";
import { render } from "@testing-library/react";
import { VirtualTableSelect } from "../src";

describe("VirtualTableSelect", () => {
    const select = (value: string | number | undefined, options: { value: string | number; label: string }[]) => <VirtualTableSelect
        options={options} value={value} disabled={false} focused={false} updateValue={() => undefined}/>;

    test("shows nothing for a missing value", () => {
        const { container } = render(select(undefined, [{ value: "a", label: "Alpha" }]));
        expect(container.textContent).toBe("");
    });

    test("shows the label of a number option", () => {
        const { container } = render(select(1, [{ value: 1, label: "One" }]));
        expect(container.textContent).toBe("One");
    });

    test("shows a value that is not an option as it is, and an empty option's label", () => {
        const { container, rerender } = render(select("legacy", [{ value: "a", label: "Alpha" }]));
        expect(container.textContent).toBe("legacy");
        rerender(select("", [{ value: "", label: "None" }]));
        expect(container.textContent).toBe("None");
    });
});
