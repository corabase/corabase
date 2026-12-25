import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "../src/components/Popover";

global.ResizeObserver = class ResizeObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
};

/** A popover is a dialog to a screen reader, which read each one as "dialog" and no more. */
describe("what a popover is called", () => {
    it("is called after the button that opens it", () => {
        render(<>
            <Popover trigger={<button type="button" aria-label="Sort"/>}>keys</Popover>
            <Popover trigger={<button type="button">View <b>mode</b></button>}>modes</Popover>
        </>);
        fireEvent.click(screen.getByRole("button", { name: "Sort" }));
        expect(screen.getByRole("dialog", { name: "Sort" }).textContent).toBe("keys");
        fireEvent.click(screen.getByText(/View/));
        expect(screen.getByRole("dialog", { name: "View mode" }).textContent).toBe("modes");
    });
});
