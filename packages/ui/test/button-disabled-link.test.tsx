/**
 * A disabled Button drawn as another element does nothing when clicked.
 */
import React from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { Button } from "../src";

describe("a disabled Button", () => {
    test("drawn as a link is not followed, does not click and is not a tab stop", () => {
        const onClick = jest.fn();
        render(<Button component="a" href="#there" disabled onClick={onClick}>Go</Button>);
        const link = screen.getByText("Go");
        const click = createEvent.click(link);
        fireEvent(link, click);
        expect(click.defaultPrevented).toBe(true);
        expect(onClick).not.toHaveBeenCalled();
        expect(link.getAttribute("aria-disabled")).toBe("true");
        expect(link.tabIndex).toBe(-1);
    });

    test("drawn as a button by name is natively disabled", () => {
        render(<Button component="button" disabled>Go</Button>);
        expect(screen.getByRole<HTMLButtonElement>("button").disabled).toBe(true);
    });

    test("an enabled link is a plain link", () => {
        const onClick = jest.fn();
        render(<Button component="a" href="#there" onClick={onClick}>Go</Button>);
        const link = screen.getByText("Go");
        fireEvent.click(link);
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(link.hasAttribute("aria-disabled")).toBe(false);
        expect(link.hasAttribute("tabindex")).toBe(false);
    });
});
