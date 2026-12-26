/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { isKeyHandled } from "../src/util/keys";
import { VirtualTableInput } from "../src/components/VirtualTable/fields/VirtualTableInput";

/**
 * Japanese, Chinese and Korean are typed through an input method: Enter picks
 * the characters it offers and Escape drops them. Those keys reach the page as
 * well, marked `isComposing`, or only with `keyCode` 229 in Safari. A
 * table cell took such an Escape for its own and put the old text back.
 */
const FROM_INPUT_METHOD = [
    ["Chrome and Firefox", { isComposing: true }],
    ["Safari", { keyCode: 229 }]
] as const;

describe.each(FROM_INPUT_METHOD)("a key the input method took, in %s", (_browser, mark) => {
    it("counts as handled", () => {
        const event = new KeyboardEvent("keydown", { key: "Enter", ...mark });
        expect(isKeyHandled(event)).toBe(true);
        expect(isKeyHandled(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(false);
    });

    it("does not undo what a table cell holds", () => {
        const updateValue = jest.fn();
        render(<VirtualTableInput name="City" value="" focused disabled={false} updateValue={updateValue}/>);
        const cell = screen.getByLabelText("City");
        fireEvent.change(cell, { target: { value: "東京と" } });
        fireEvent.keyDown(cell, { key: "Escape", ...mark });
        fireEvent.blur(cell);
        expect(updateValue).toHaveBeenCalledWith("東京と");
    });
});
