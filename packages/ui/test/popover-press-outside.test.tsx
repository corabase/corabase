/**
 * A press outside an open popover closes it, whatever becomes of its click.
 *
 * Radix waits for the click, and takes one that was stopped on its way up as
 * a press somebody else has dealt with. Every cell of a table stops its click
 * (the row is not to open), so a popover opened from a table's toolbar stayed
 * open over the cell that was pressed, and beside the editor it opened. A cell
 * replaced by its editor under the press has no click at all.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Popover, type PopoverProps } from "../src/components/Popover";

global.ResizeObserver = class ResizeObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
};

// jsdom has no PointerEvent, and without one a press has no button.
if (typeof window.PointerEvent === "undefined") {
    Object.defineProperty(window, "PointerEvent", { value: class extends MouseEvent {}, configurable: true });
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const later = () => act(() => { jest.advanceTimersByTime(50); });
const isOpen = () => screen.queryByText("inside") !== null;

function press(element: Element, click = true) {
    fireEvent.pointerDown(element, { button: 0 });
    if (element instanceof HTMLElement) act(() => element.focus());
    fireEvent.pointerUp(element, { button: 0 });
    fireEvent.mouseUp(element, { button: 0 });
    if (click) fireEvent.click(element, { button: 0 });
    later();
}

function show(props: Partial<PopoverProps> = {}) {
    render(<>
        <Popover trigger={<button type="button">trigger</button>} {...props}><button type="button">inside</button></Popover>
        <button type="button" onClick={(event) => event.stopPropagation()}>cell</button>
        <button type="button">plain</button>
    </>);
    press(screen.getByText("trigger"));
}

describe("a popover and a press outside it", () => {
    it.each(["cell", "plain"])("closes, and leaves the focus where the press put it: %s", (where) => {
        show();
        expect(isOpen()).toBe(true);
        press(screen.getByText(where));
        expect(isOpen()).toBe(false);
        expect(document.activeElement).toBe(screen.getByText(where));
    });

    it("closes when the press has no click, and not for a finger that scrolls", () => {
        show();
        fireEvent.pointerDown(screen.getByText("plain"), { button: 0 });
        fireEvent.pointerCancel(screen.getByText("plain"));
        later();
        expect(isOpen()).toBe(true);
        press(screen.getByText("plain"), false);
        expect(isOpen()).toBe(false);
    });

    it("asks a controlled one to close once", () => {
        const onOpenChange = jest.fn();
        show({ open: true, onOpenChange });
        onOpenChange.mockClear();
        press(screen.getByText("cell"));
        expect(onOpenChange.mock.calls).toEqual([[false]]);
        press(screen.getByText("plain"));
        expect(onOpenChange.mock.calls).toEqual([[false], [false]]);
    });

    it("stays for a press inside it, and opens and closes from its trigger", () => {
        show();
        press(screen.getByText("inside"));
        expect(isOpen()).toBe(true);
        press(screen.getByText("trigger"));
        expect(isOpen()).toBe(false);
        press(screen.getByText("trigger"));
        expect(isOpen()).toBe(true);
    });

    it("stays for a press in a layer opened from it", () => {
        render(<Popover trigger={<button type="button">trigger</button>}>
            <span>inside</span>
            <Popover trigger={<button type="button">second</button>}>
                <button type="button" onClick={(event) => event.stopPropagation()}>deeper</button>
            </Popover>
        </Popover>);
        press(screen.getByText("trigger"));
        press(screen.getByText("second"));
        press(screen.getByText("deeper"));
        expect(isOpen()).toBe(true);
        expect(screen.queryByText("deeper")).not.toBeNull();
    });
});
