/**
 * A chip with an `onClick` is a button for the keyboard and for a screen
 * reader, and one without is only text. The clickable chip had neither a role
 * nor a tab stop, so what it did — pick a webhook's events, take a scope off a
 * role — could only be done with a pointer.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Chip } from "../src";

describe.each(["tinted", "dot"] as const)("a %s chip", (variant) => {
    test("with an onClick is focusable and answers Enter and Space", () => {
        const onClick = jest.fn();
        render(<Chip variant={variant} onClick={onClick}>orders</Chip>);
        const chip = screen.getByRole("button", { name: "orders" });
        expect(chip.tabIndex).toBe(0);
        fireEvent.keyDown(chip, { key: "Enter" });
        expect(onClick).toHaveBeenCalledTimes(1);
        // Claimed, so Space does not also scroll the page.
        expect(fireEvent.keyDown(chip, { key: " " })).toBe(false);
        expect(onClick).toHaveBeenCalledTimes(2);
        fireEvent.keyDown(chip, { key: "a" });
        expect(onClick).toHaveBeenCalledTimes(2);
        fireEvent.click(chip);
        expect(onClick).toHaveBeenCalledTimes(3);
    });

    test("leaves the keys of a control inside it alone", () => {
        const onClick = jest.fn();
        render(<Chip variant={variant} onClick={onClick}><input aria-label="inner"/></Chip>);
        expect(fireEvent.keyDown(screen.getByLabelText("inner"), { key: " " })).toBe(true);
        expect(onClick).not.toHaveBeenCalled();
    });

    test("without an onClick is text", () => {
        const { container } = render(<Chip variant={variant}>orders</Chip>);
        expect(screen.queryByRole("button")).toBeNull();
        expect(container.querySelector("[tabindex]")).toBeNull();
    });
});
