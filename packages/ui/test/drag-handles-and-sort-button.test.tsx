/**
 * What the keyboard and a screen reader find on things that drag.
 *
 * Table columns, board columns and board cards drag with the pointer only.
 * Each still spread dnd-kit's handle attributes, so it was a tab stop that did
 * nothing, a button around other buttons, and — where the order is fixed — a
 * disabled one, described by "press space to pick up". And the one header
 * control that does work from the keyboard, the sort, existed only while the
 * mouse was over the column.
 */
import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { KanbanView, VirtualTable, type VirtualTableColumn, type VirtualTableSortKey } from "../src";

jest.mock("react-use-measure", () => () => [
    () => undefined,
    { width: 1000, height: 540, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }
]);

class NoObserver {
    observe() { /* nothing laid out */ }
    unobserve() { /* nothing laid out */ }
    disconnect() { /* nothing laid out */ }
}
beforeAll(() => {
    Element.prototype.scrollTo = () => undefined;
    Object.defineProperty(window, "IntersectionObserver", { configurable: true, value: NoObserver });
    Object.defineProperty(window, "ResizeObserver", { configurable: true, value: NoObserver });
});

const columns: VirtualTableColumn[] = [
    { key: "id", title: "Id", width: 120, frozen: true },
    { key: "name", title: "Name", width: 200, sortable: true },
    { key: "note", title: "Note", width: 200 }
];

function table(props: { reorderable: boolean; sortBy?: VirtualTableSortKey[]; onSort?: (sortBy?: VirtualTableSortKey[]) => void }) {
    return <VirtualTable data={[{ id: "1", name: "One", note: "" }]} columns={columns}
        sortBy={props.sortBy}
        onSortByUpdate={props.onSort}
        onColumnsOrderChange={props.reorderable ? () => undefined : undefined}
        cellRenderer={() => <span>cell</span>}/>;
}

/** What Tab stops at, or a screen reader calls a control, in document order. */
const controls = (container: HTMLElement) => Array.from(container.querySelectorAll("button, [tabindex], [role=button]"));

describe.each([true, false])("a table header, columns reorderable: %s", (reorderable) => {
    test("the sort button of a sortable column is its only control", () => {
        const { container } = render(table({ reorderable }));
        const sort = screen.getByRole("button", { name: /^Name — Click to sort ascending/ });
        expect(controls(container)).toEqual([sort]);
        expect(container.querySelector("[aria-roledescription], [aria-disabled]")).toBeNull();
    });

    test("the sort button sorts without the mouse having been over the column", () => {
        const sorts: (VirtualTableSortKey[] | undefined)[] = [];
        render(table({ reorderable, onSort: (sortBy) => sorts.push(sortBy) }));
        fireEvent.click(screen.getByRole("button", { name: /^Name — Click to sort ascending/ }));
        expect(sorts).toEqual([[["name", "asc"]]]);
    });
});

test("each sort button says which column it sorts, and how it is sorted", () => {
    const two = columns.map(column => ({ ...column, sortable: column.key !== "id" }));
    render(<VirtualTable data={[]} columns={two} sortBy={[["note", "desc"]]} cellRenderer={() => null}/>);
    expect(screen.getAllByRole("button").map(button => button.getAttribute("aria-label")?.split(". ")[0]))
        .toEqual(["Name — Click to sort ascending", "Note — Sorted descending"]);
});

test("the sort button takes no room until it is hovered, focused or sorting", () => {
    const { rerender } = render(table({ reorderable: false }));
    const place = () => screen.getByRole("button", { name: /sort/i }).closest(".flex-shrink-0")?.classList;
    expect(place()?.contains("absolute")).toBe(true);
    expect(place()?.contains("has-[:focus-visible]:static")).toBe(true);
    fireEvent.mouseEnter(screen.getByText("Name"));
    expect(place()?.contains("absolute")).toBe(false);
    fireEvent.mouseLeave(screen.getByText("Name"));
    expect(place()?.contains("absolute")).toBe(true);
    rerender(table({ reorderable: false, sortBy: [["name", "asc"]] }));
    expect(place()?.contains("absolute")).toBe(false);
});

test.each([true, false])("a board's columns are named groups and its cards are plain, columns reorderable: %s", (reorderable) => {
    const { container } = render(<KanbanView
        columns={["todo", "done"]}
        columnLabels={{ todo: "To do", done: "Done" }}
        data={[{ id: "card-1", data: { status: "todo" } }]}
        assignColumn={(item) => item.data.status}
        allowColumnReorder={reorderable}
        onAddItemToColumn={() => undefined}
        ItemComponent={({ item }) => <a href="#card">{item.id}</a>}/>);
    const todo = screen.getByRole("group", { name: "To do" });
    expect(within(todo).getByText("card-1")).toBeTruthy();
    expect(controls(container).map(control => control.getAttribute("aria-label"))).toEqual(["Add to To do", "Add to Done"]);
    expect(container.querySelector("[aria-roledescription], [aria-disabled]")).toBeNull();
});
