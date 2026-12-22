/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { Checkbox } from "../src/components/Checkbox";

/**
 * A `Checkbox` with no `onCheckedChange` is a tick mark for a value (a record's
 * boolean in a preview). It was a `button` all the same: a tab stop that did
 * nothing, and a button inside a button wherever the preview sits in one —
 * the relation picker's trigger showing the record it holds.
 */
describe("a Checkbox that only shows a value", () => {
    afterEach(() => { jest.restoreAllMocks(); });

    it("sits inside a button without nesting one, or adding a tab stop", () => {
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const onClick = jest.fn();
        const { container } = render(<button onClick={onClick}><Checkbox checked padding={false}/></button>);

        expect(errors).not.toHaveBeenCalled();
        expect(container.querySelectorAll("button")).toHaveLength(1);
        expect(container.querySelectorAll("button [tabindex]")).toHaveLength(0);
        // A click on the mark is a click on what holds it.
        fireEvent.click(screen.getByRole("checkbox", { hidden: true }));
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("is still announced as a checkbox with its state", () => {
        render(<>
            <Checkbox checked aria-label="on"/>
            <Checkbox checked={false} aria-label="off"/>
            <Checkbox checked={false} indeterminate aria-label="some"/>
            <Checkbox checked disabled aria-label="disabled"/>
        </>);
        const state = (name: string) => screen.getByRole("checkbox", { name }).getAttribute("aria-checked");
        expect([state("on"), state("off"), state("some")]).toEqual(["true", "false", "mixed"]);
        expect(screen.getByRole("checkbox", { name: "disabled" }).getAttribute("aria-disabled")).toBe("true");
        // The tick is drawn only when there is something to tick.
        expect(screen.getByRole("checkbox", { name: "on" }).querySelector("svg")).toBeTruthy();
        expect(screen.getByRole("checkbox", { name: "off" }).querySelector("svg")).toBeNull();
    });
});

describe("a Checkbox that can be changed", () => {
    it("stays a focusable button that toggles", () => {
        const onCheckedChange = jest.fn();
        render(<Checkbox checked={false} onCheckedChange={onCheckedChange} aria-label="pick"/>);
        const box = screen.getByRole("checkbox", { name: "pick" });
        expect(box.tagName).toBe("BUTTON");
        fireEvent.click(box);
        expect(onCheckedChange).toHaveBeenCalledWith(true);
    });
});
