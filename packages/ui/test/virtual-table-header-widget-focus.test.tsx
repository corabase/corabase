import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { VirtualTableHeader } from "../src/components/VirtualTable/VirtualTableHeader";

/**
 * What a caller puts in a column's header (`AdditionalHeaderWidget`) is told
 * when to show itself with `onHover`, which only a pointer could turn on: the
 * keyboard went from one header's sort button to the next and never saw it.
 */
function show() {
    render(<>
        <VirtualTableHeader
            resizeHandleRef={React.createRef<HTMLDivElement>()}
            columnIndex={0}
            isResizingIndex={-1}
            sort={undefined}
            onColumnSort={() => undefined}
            onFilterUpdate={() => undefined}
            column={{ key: "title", title: "Title", width: 200, sortable: true, align: "left", headerAlign: "left" }}
            AdditionalHeaderWidget={({ onHover }) => onHover ? <button>Summarise</button> : null}/>
        <button>after the table</button>
    </>);
    return screen.getByRole("button", { name: /Title/ });
}
const widget = () => screen.queryByRole("button", { name: "Summarise" });

/** jsdom does not tell a keyboard's focus from a pointer's. */
function focusVisible(visible: boolean) {
    const matches = Element.prototype.matches;
    return jest.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
        return selector === ":focus-visible" ? visible && this === document.activeElement : matches.call(this, selector);
    });
}

afterEach(() => { jest.restoreAllMocks(); });

test("a header's widget shows while the keyboard is in the header", () => {
    focusVisible(true);
    const sort = show();
    expect(widget()).toBeNull();
    act(() => sort.focus());
    expect(widget()).toBeInTheDocument();
    // Moving on to the widget itself keeps it.
    act(() => widget()?.focus());
    expect(widget()).toHaveFocus();
    act(() => screen.getByText("after the table").focus());
    expect(widget()).toBeNull();
});

test("a click leaves nothing behind once the pointer is gone", () => {
    focusVisible(false);
    const sort = show();
    fireEvent.mouseEnter(sort.closest(".select-none")!);
    expect(widget()).toBeInTheDocument();
    act(() => sort.focus());
    fireEvent.mouseLeave(sort.closest(".select-none")!);
    expect(widget()).toBeNull();
});
