/**
 * Picking with Enter leaves the open list where it is, under the highlight.
 */
import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MultiSelect, MultiSelectItem } from "../src";

beforeAll(() => {
    global.ResizeObserver = class {
        observe() { /* nothing laid out */ }
        unobserve() { /* nothing laid out */ }
        disconnect() { /* nothing laid out */ }
    };
    Element.prototype.scrollIntoView = () => undefined;
});

test("Enter picks an option of a MultiSelect and leaves the open list in its order", () => {
    const Owner = () => {
        const [value, setValue] = useState<string[]>([]);
        return <MultiSelect aria-label="Letters" open={true} value={value} onValueChange={setValue}>
            {["alpha", "bravo", "charlie", "delta"].map(o => <MultiSelectItem key={o} value={o}>{o}</MultiSelectItem>)}
        </MultiSelect>;
    };
    render(<Owner/>);
    const input = screen.getByPlaceholderText("Search...");
    const options = () => Array.from(document.querySelectorAll("[cmdk-item]")).map(option => option.textContent);
    const press = (key: string) => fireEvent.keyDown(input, { key });
    const before = options();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "Enter", "ArrowDown", "Enter"]) press(key);
    expect(options()).toEqual(before);
    expect(screen.getByLabelText("Letters").parentElement?.textContent).toBe("charliedelta");
});

test("the search box of a MultiSelect has a name", () => {
    render(<MultiSelect aria-label="Letters" open={true} value={[]}><MultiSelectItem value="a">a</MultiSelectItem></MultiSelect>);
    expect(screen.getByRole("combobox", { name: "Search..." })).toBeTruthy();
});
