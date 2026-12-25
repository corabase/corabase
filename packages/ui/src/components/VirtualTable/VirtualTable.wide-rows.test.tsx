/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { VirtualTable } from "./VirtualTable";
import { CellRendererParams, VirtualTableColumn } from "./VirtualTableProps";

// jsdom lays nothing out: the table is 1000 × 500.
jest.mock("react-use-measure", () => {
    return () => [
        () => undefined,
        { width: 1000, height: 500, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }
    ];
});

beforeAll(() => {
    // react-window clamps a scroll to `scrollHeight - clientHeight`.
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 500 });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 200_000 });
});

global.ResizeObserver = class ResizeObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

type Row = Record<string, string>;

const ROW_HEIGHT = 50;
const COLUMN_COUNT = 40;
/** 1000 px of 100 px columns, and the margin on the one side that has columns: under half of them. */
const DRAWN_AT_ONCE = 16;

const columns: VirtualTableColumn[] = Array.from({ length: COLUMN_COUNT }, (_, c) => ({
    key: `c${c}`,
    title: `Column ${c}`,
    width: 100
}));
const rows: Row[] = Array.from({ length: 2000 }, (_, r) =>
    Object.fromEntries(columns.map((column) => [column.key, `${r}:${column.key}`])));

function setup(tableColumns = columns, data: Row[] = rows) {
    const cellRenderer = jest.fn(({ rowData, column }: CellRendererParams<Row>) =>
        <button type={"button"}>{rowData?.[column.key]}</button>);
    const element = (cols: VirtualTableColumn[]) => <VirtualTable data={data}
        columns={cols}
        rowHeight={ROW_HEIGHT}
        cellRenderer={cellRenderer}/>;
    const utils = render(element(tableColumns));
    const scroller = utils.container.querySelector("#virtual-table")!.parentElement as HTMLElement;
    const scrollTo = async (to: { top?: number; left?: number }) => {
        await act(async () => {
            if (to.top !== undefined) scroller.scrollTop = to.top;
            if (to.left !== undefined) scroller.scrollLeft = to.left;
            fireEvent.scroll(scroller);
        });
    };
    const settle = async () => {
        for (let i = 0; i < 100; i++) await act(async () => { jest.advanceTimersByTime(20); });
    };
    /** The columns of a row that have their cell, by index. */
    const drawn = (row: number) => Array.from({ length: tableColumns.length }, (_, c) => c)
        .filter((c) => utils.queryByText(`${row}:c${c}`));
    const mounted = () => utils.container.querySelectorAll("[data-vt-col]").length / tableColumns.length;
    return { ...utils, cellRenderer, scroller, scrollTo, settle, drawn, mounted, element };
}

const all = columns.map((_, index) => index);

describe("VirtualTable with more columns than fit", () => {

    it("first draws the cells in the window, and every other one once it rests", async () => {
        const { cellRenderer, drawn, settle, mounted } = setup();
        expect(cellRenderer.mock.calls.length).toBeLessThanOrEqual(mounted() * DRAWN_AT_ONCE);
        expect(drawn(0).slice(0, 10)).toEqual(all.slice(0, 10));

        await settle();
        expect(drawn(0)).toEqual(all);
        expect(drawn(9)).toEqual(all);
        // Each cell once: filling a row in draws none of the cells it had.
        expect(cellRenderer.mock.calls.length).toBe(mounted() * COLUMN_COUNT);
    });

    it("scrolling down draws only the cells it shows, of the rows it brings in", async () => {
        const { cellRenderer, scrollTo, settle, drawn } = setup();
        await settle();
        cellRenderer.mockClear();
        for (let step = 1; step <= 20; step++) await scrollTo({ top: step * ROW_HEIGHT });
        expect(cellRenderer.mock.calls.length).toBeLessThanOrEqual(22 * DRAWN_AT_ONCE);
        expect(drawn(25).slice(0, 10)).toEqual(all.slice(0, 10));
        await settle();
        expect(drawn(25)).toEqual(all);
    });

    it("draws a row where the table is scrolled to, sideways too", async () => {
        const { scrollTo, drawn } = setup();
        // Before any row was filled in, so the first rows follow as well.
        await scrollTo({ left: 2000 });
        expect(drawn(0)).toEqual(expect.arrayContaining(all.slice(20, 30)));
        // What was drawn stays: a value being typed there is not thrown away.
        expect(drawn(0)).toEqual(expect.arrayContaining(all.slice(0, 10)));
        await scrollTo({ top: 1000 });
        expect(drawn(25)).toEqual(expect.arrayContaining(all.slice(20, 30)));
        expect(drawn(25)).not.toContain(0);
    });

    it("draws the cells between, for a table dragged far to the side and part of the way back", async () => {
        const { scrollTo, drawn } = setup();
        await scrollTo({ left: 3000 });
        await scrollTo({ left: 1500 });
        expect(drawn(0)).toEqual(expect.arrayContaining(all.slice(15, 25)));
        expect(drawn(9)).toEqual(expect.arrayContaining(all.slice(15, 25)));
    });

    it("does not fill rows in while the table is still scrolling", async () => {
        const { drawn, scrollTo, settle } = setup();
        await settle();
        for (let step = 1; step <= 40; step++) {
            await scrollTo({ top: 5000 + step });
            await act(async () => { jest.advanceTimersByTime(16); });
        }
        expect(drawn(102)).toContain(0);
        expect(drawn(102)).not.toContain(39);
        await settle();
        expect(drawn(102)).toEqual(all);
    });

    it("has every cell before Tab leaves the one it is in", async () => {
        const { scroller, drawn } = setup();
        expect(drawn(0)).not.toEqual(all);
        fireEvent.keyDown(scroller.querySelector("button")!, { key: "Tab" });
        expect(drawn(0)).toEqual(all);
        expect(drawn(9)).toEqual(all);
    });

    it("has every cell before Shift+Tab comes in from the page after it", async () => {
        const { drawn, unmount } = setup();
        expect(drawn(0)).not.toEqual(all);
        // The row's last cell drawn so far was in its middle, and took the focus.
        fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
        expect(drawn(0)).toEqual(all);
        unmount();
        fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
    });

    it("draws a frozen column wherever it is, and the cells the columns' new widths bring in", async () => {
        const withFrozen = columns.map((column, index) => index === 35 ? { ...column, frozen: true } : column);
        const { drawn, rerender, element } = setup(withFrozen);
        expect(drawn(0)).toContain(35);
        expect(drawn(0)).not.toContain(30);
        rerender(element(withFrozen.map((column) => ({ ...column, width: 20 }))));
        expect(drawn(0)).toEqual(all);
    });

    it("draws whole rows at once when their columns fit", () => {
        const { drawn } = setup(columns.slice(0, 10));
        expect(drawn(0)).toEqual(all.slice(0, 10));
    });
});
