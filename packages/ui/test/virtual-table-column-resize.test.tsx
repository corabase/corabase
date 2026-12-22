/**
 * A column's edge, dragged and clicked.
 *
 * The width was read as the pointer's distance from the column's left edge.
 * A column at the very left of the window has that edge at 0, which read as
 * "not laid out", so it could not be resized; and the handle is 6px wide, so
 * a click on it, moving nothing, took the few pixels to its right off the
 * column and saved that.
 */
import React from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { VirtualTable, type VirtualTableColumn } from "../src";

jest.mock("react-use-measure", () => () => [
    () => undefined,
    { width: 1000, height: 540, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }
]);

let left = 0;
const WIDTH = 200;
beforeAll(() => {
    global.ResizeObserver = class {
        observe() { /* nothing laid out */ }
        unobserve() { /* nothing laid out */ }
        disconnect() { /* nothing laid out */ }
    };
    jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(left, 0, WIDTH, 40));
});
afterAll(() => {
    jest.restoreAllMocks();
});

const columns: VirtualTableColumn[] = [{ key: "name", title: "Name", width: WIDTH, resizable: true }];

function setup() {
    const widths: number[] = [];
    const { container } = render(<VirtualTable data={[{ name: "One" }]} columns={columns}
        onColumnResizeEnd={({ width }) => widths.push(width)}
        cellRenderer={() => <span>cell</span>}/>);
    const handle = container.querySelector<HTMLElement>("[data-no-dnd]");
    if (!handle) throw new Error("no handle");
    /** Presses `inset` px left of the column's right edge. */
    const press = (inset: number) => {
        const down = createEvent.pointerDown(handle);
        Object.defineProperty(down, "clientX", { value: left + WIDTH - inset });
        fireEvent(handle, down);
    };
    return { widths, press, name: screen.getByText("Name") };
}

test.each([0, 40, -30])("a column whose left edge is at %d follows the pointer", (x) => {
    left = x;
    const { widths, press } = setup();
    press(3);
    fireEvent.mouseMove(document, { clientX: x + WIDTH + 47 });
    fireEvent.mouseUp(document, { clientX: x + WIDTH + 47 });
    // 50px of movement from 3px inside the edge: 50px wider, not 47.
    expect(widths).toEqual([250]);
});

test.each([0, 40])("a click on the edge of a column at %d changes nothing", (x) => {
    left = x;
    const { widths, press } = setup();
    press(3);
    fireEvent.mouseUp(document, { clientX: x + WIDTH - 3 });
    expect(widths).toEqual([]);
});

test("a column is dragged to its narrowest, not past it", () => {
    left = 0;
    const { widths, press } = setup();
    press(3);
    fireEvent.mouseUp(document, { clientX: 0 });
    expect(widths).toEqual([100]);
});
