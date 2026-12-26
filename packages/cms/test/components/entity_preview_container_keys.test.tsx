/**
 * @jest-environment jsdom
 */
/**
 * The box a referenced record is previewed in. With something to do it is a
 * button; without, it is no stop on the way through a form. A key pressed on a
 * control inside it (the button that opens the record) belongs to that control.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { EntityPreviewContainer } from "../../src/components/EntityPreviewBinding";

describe("the entity preview's box", () => {
    it("is no tab stop when a click on it does nothing", () => {
        const { container } = render(<EntityPreviewContainer>Ada</EntityPreviewContainer>);
        expect(container.querySelector("[tabindex]")).toBeNull();
    });

    it("answers its own keys and leaves those of a control inside alone", () => {
        const onClick = jest.fn();
        render(<EntityPreviewContainer onClick={onClick}>Ada <button>open</button></EntityPreviewContainer>);
        const box = screen.getByRole("button", { name: /Ada/ });
        expect(box.tabIndex).toBe(0);

        // Not claimed, so the browser clicks the inner button.
        expect(fireEvent.keyDown(screen.getByRole("button", { name: "open" }), { key: "Enter" })).toBe(true);
        expect(onClick).not.toHaveBeenCalled();

        expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});
