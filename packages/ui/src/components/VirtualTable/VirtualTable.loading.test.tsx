/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, render, screen } from "@testing-library/react";
import { VirtualTable } from "./VirtualTable";
import { VirtualTableColumn } from "./VirtualTableProps";

/**
 * A table still waiting for its first rows says so. It drew its header over an
 * empty body, which on a slow connection reads as a table with nothing in it.
 */

jest.mock("react-use-measure", () => () => [
    () => undefined,
    { width: 1000, height: 600, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }
]);

Element.prototype.scrollTo = function () { /* nothing laid out */ };

global.ResizeObserver = class ResizeObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
};

const columns: VirtualTableColumn[] = [{ key: "name", title: "Name", width: 200 }];

const draw = (props: { data?: { name: string }[], loading?: boolean, error?: Error }) => act(async () => {
    render(<VirtualTable<{ name: string }> columns={columns} rowHeight={54} headerHeight={40} {...props}
        emptyComponent={<span>Nothing here</span>}
        cellRenderer={({ rowData }) => <span>{rowData?.name}</span>}/>);
});

describe("VirtualTable with no rows yet", () => {

    it.each([["no answer yet", undefined], ["an empty list so far", []]])("shows that it is loading: %s", async (_name, data) => {
        await draw({ data, loading: true });
        expect(screen.getByRole("status")).toBeTruthy();
        expect(screen.queryByText("Nothing here")).toBeNull();
    });

    it("says there is nothing once the answer is in", async () => {
        await draw({ data: [], loading: false });
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.getByText("Nothing here")).toBeTruthy();
    });

    it("keeps its rows while more of them load", async () => {
        await draw({ data: [{ name: "Ada" }], loading: true });
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.getByText("Ada")).toBeTruthy();
    });
});
