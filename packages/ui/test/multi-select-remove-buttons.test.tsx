import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { MultiSelect, MultiSelectItem } from "../src";

// cmdk measures its list; jsdom has neither of these.
class NoopResizeObserver implements ResizeObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
}
globalThis.ResizeObserver = NoopResizeObserver;
Element.prototype.scrollIntoView = function () { /* noop */ };

/**
 * The X on a chosen value and the one that empties the field.
 *
 * Both were bare icons inside the trigger, which is a button: no tab stop, no
 * name, and nothing a screen reader could tell from the field itself. They are
 * buttons now, beside the trigger and not in it.
 */
function Tags({ initial = ["a", "b"], ...props }: Partial<React.ComponentProps<typeof MultiSelect>> & { initial?: string[] }) {
    const [value, setValue] = useState<string[]>(initial);
    return <MultiSelect value={value} onValueChange={setValue} placeholder="Pick tags" {...props}>
        <MultiSelectItem value="a">Alpha</MultiSelectItem>
        <MultiSelectItem value="b">Beta</MultiSelectItem>
    </MultiSelect>;
}

const button = (name: string) => screen.getByRole("button", { name });
const names = () => screen.getAllByRole("button").map(element => element.getAttribute("aria-label"));

describe("the values of a MultiSelect", () => {
    it("are taken off one by one with buttons of their own", () => {
        render(<Tags label="Tags"/>);
        const trigger = button("Tags");
        const remove = button("Remove Alpha");
        expect(remove.tabIndex).toBe(0);
        // A button in a button has no place in the tab order a reader can explain.
        expect(trigger).not.toContainElement(remove);

        remove.focus();
        fireEvent.click(remove);
        expect(screen.queryByRole("button", { name: "Remove Alpha" })).toBeNull();
        expect(button("Remove Beta")).toBeInTheDocument();
        // It did not open the list, and the focus is not lost with the chip.
        expect(screen.queryByRole("listbox")).toBeNull();
        expect(trigger).toHaveFocus();
    });

    it("are all taken off with another", () => {
        render(<Tags label="Tags"/>);
        fireEvent.click(button("Clear"));
        expect(screen.getByText("Pick tags")).toBeInTheDocument();
        expect(button("Tags")).toHaveFocus();
        expect(names()).toEqual(["Tags"]);
    });

    it("cannot be taken off a disabled one", () => {
        render(<Tags label="Tags" disabled/>);
        for (const name of ["Tags", "Remove Alpha", "Clear"]) expect(button(name)).toBeDisabled();
        fireEvent.click(screen.getByText("Alpha"));
        expect(screen.queryByRole("listbox")).toBeNull();
    });

    it("name a field that has no name, without the buttons beside them", () => {
        render(<Tags/>);
        expect(button("Alpha Beta")).toBeInTheDocument();
    });

    it("cover the trigger, and a click on one opens the list as a click on the trigger does", () => {
        render(<Tags label="Tags"/>);
        fireEvent.click(screen.getByText("Alpha"));
        expect(screen.getByRole("listbox")).toBeInTheDocument();
    });

    it("can be cleared from the open list with the keyboard", () => {
        render(<Tags label="Tags" includeClear={false}/>);
        fireEvent.click(button("Tags"));
        const clear = button("Clear");
        expect(clear.tabIndex).toBe(0);
        clear.focus();
        fireEvent.click(clear);
        expect(screen.getByText("Pick tags")).toBeInTheDocument();
        expect(screen.getByPlaceholderText("Search...")).toHaveFocus();
    });
});
