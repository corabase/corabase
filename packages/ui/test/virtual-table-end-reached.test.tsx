/**
 * When a table asks its owner for the next page.
 *
 * It asks once per length it holds. The offset it last asked at used to be the
 * guard, so a sort from outside the table after a deep scroll, an end reached
 * while a read ran, or a first page barely taller than the table left it
 * waiting for an offset the rows could not reach, and paging stopped for good.
 */
import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { VirtualTable, type VirtualTableColumn, type VirtualTableSortKey } from "../src";

const mockBounds = { width: 1000, height: 540, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 };
jest.mock("react-use-measure", () => () => [() => undefined, mockBounds]);

const ROW_HEIGHT = 48;
const HEADER_HEIGHT = 40;
const columns: VirtualTableColumn[] = [{ key: "name", title: "Name", width: 200, sortable: true }];

beforeAll(() => {
    Element.prototype.scrollTo = () => undefined;
    global.ResizeObserver = class {
        observe() { /* nothing laid out */ }
        unobserve() { /* nothing laid out */ }
        disconnect() { /* nothing laid out */ }
    };
});
beforeEach(() => {
    mockBounds.height = 540;
});

type State = { rows: number; loading?: boolean; error?: Error; sortBy?: VirtualTableSortKey[] };

/** A table whose owner is the test: it changes only what `update` says. */
function setup(initial: State, onAsk?: (state: State) => State | undefined) {
    let state = initial;
    const asks: number[] = [];
    const view = () => <VirtualTable
        data={Array.from({ length: state.rows }, (_, i) => ({ name: `r${i}` }))}
        columns={columns}
        rowHeight={ROW_HEIGHT}
        headerHeight={HEADER_HEIGHT}
        loading={state.loading}
        error={state.error}
        // A new, equal array each time, as an owner that builds it inline passes.
        sortBy={state.sortBy?.map(([key, direction]) => [key, direction])}
        onEndReached={() => {
            asks.push(state.rows);
            const next = onAsk?.(state);
            if (next) queueMicrotask(() => update(next));
        }}
        cellRenderer={() => <span>cell</span>}/>;
    const utils = render(view());
    const update = (next: Partial<State>) => {
        state = { ...state, ...next };
        act(() => utils.rerender(view()));
    };
    const scroller = utils.container.querySelector("#virtual-table")?.parentElement;
    if (!scroller) throw new Error("no scroller");
    const maxScroll = () => Math.max(0, state.rows * ROW_HEIGHT + HEADER_HEIGHT - mockBounds.height);
    const scrollTo = async (to: "end" | number) => {
        Object.defineProperty(scroller, "clientHeight", { value: mockBounds.height, configurable: true });
        Object.defineProperty(scroller, "scrollHeight", { value: state.rows * ROW_HEIGHT + HEADER_HEIGHT, configurable: true });
        Object.defineProperty(scroller, "scrollTop", { value: to === "end" ? maxScroll() : to, configurable: true });
        await act(async () => {
            fireEvent.scroll(scroller);
        });
    };
    return { asks, update, scrollTo, maxScroll };
}

const nextPage = (size: number) => (state: State): State => ({ ...state, rows: state.rows + size });

test("asks once per page, however much is scrolled at the end of it", async () => {
    const { asks, scrollTo, maxScroll } = setup({ rows: 50 });
    await scrollTo(maxScroll() - 500);
    await scrollTo(maxScroll() - 200);
    await scrollTo("end");
    expect(asks).toEqual([50]);
});

test("keeps paging after a sort from outside, however deep it had scrolled", async () => {
    const { asks, update, scrollTo } = setup({ rows: 50 }, nextPage(50));
    for (let i = 0; i < 5; i++) await scrollTo("end");
    expect(asks).toEqual([50, 100, 150, 200, 250]);
    update({ rows: 50, sortBy: [["name", "asc"]] });
    await scrollTo(0);
    await scrollTo("end");
    await scrollTo("end");
    expect(asks.slice(5)).toEqual([50, 100]);
});

test("a sort that leaves the same number of rows asks again", async () => {
    const { asks, update, scrollTo } = setup({ rows: 50 });
    await scrollTo("end");
    update({ sortBy: [["name", "asc"]] });
    await scrollTo(1000);
    await scrollTo("end");
    expect(asks).toEqual([50, 50]);
});

test("an equal sort passed with new rows is not another ask", async () => {
    const { asks, update, scrollTo } = setup({ rows: 50, sortBy: [["name", "asc"]] });
    await scrollTo("end");
    for (let i = 0; i < 4; i++) {
        update({});
        await scrollTo(1000);
        await scrollTo("end");
    }
    expect(asks).toEqual([50]);
});

test("an end reached while a read runs is asked for when the read ends", async () => {
    const { asks, update, scrollTo } = setup({ rows: 50 });
    update({ loading: true });
    await scrollTo("end");
    expect(asks).toEqual([]);
    update({ loading: false });
    expect(asks).toEqual([50]);
});

test("a first page a little taller than the table pages on", async () => {
    const { asks, scrollTo } = setup({ rows: 20 }, nextPage(20));
    expect(asks).toEqual([]);
    await scrollTo("end");
    expect(asks).toEqual([20]);
    await scrollTo("end");
    expect(asks).toEqual([20, 40]);
});

test("rows that leave room in the table are followed by a page, until they fill it", async () => {
    const { asks } = setup({ rows: 5 }, nextPage(5));
    await act(async () => undefined);
    expect(asks).toEqual([5, 10]);
});

test("a table as tall as its rows does not read everything", async () => {
    mockBounds.height = 5 * ROW_HEIGHT + HEADER_HEIGHT;
    const { asks } = setup({ rows: 5 }, nextPage(5));
    await act(async () => undefined);
    expect(asks).toEqual([]);
});

/** One page read that brings no row: loading, then not, with or without an error. */
async function emptyRead(update: (next: Partial<State>) => void, error?: Error) {
    update({ loading: true });
    update({ loading: false, error });
    await act(async () => undefined);
}

test.each([
    ["brings nothing", undefined],
    ["fails", new Error("offline")]
])("a page that %s is not asked for again until the user scrolls up and back", async (_name, error) => {
    const { asks, update, scrollTo, maxScroll } = setup({ rows: 50 });
    await scrollTo("end");
    await emptyRead(update, error);
    // Still at the end, moving down.
    await scrollTo(maxScroll() + 1);
    expect(asks).toEqual([50]);
    // On the way up, inside the end's own margin.
    for (const up of [100, 200, 300, 400]) await scrollTo(maxScroll() - up);
    expect(asks).toEqual([50]);
    await scrollTo("end");
    expect(asks).toEqual([50, 50]);
});

test("a short page that brings nothing or fails is asked for once", async () => {
    const { asks, update } = setup({ rows: 5 });
    expect(asks).toEqual([5]);
    for (let i = 0; i < 5; i++) await emptyRead(update, i % 2 ? new Error("offline") : undefined);
    expect(asks).toEqual([5]);
});
