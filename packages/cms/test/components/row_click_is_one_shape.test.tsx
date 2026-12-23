/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import type { AdminCollection, AdminRow, AnySlotContribution } from "@corabase/cms-types";
import { CollectionScopeProvider, useDataTableController } from "@corabase/app";
import { CollectionCardViewBinding, CollectionPanel, CollectionTableBinding, SelectableTable } from "@corabase/cms";
import type { VirtualTableColumn } from "@corabase/ui";
import { useEntitySelectionController } from "../../src/components/CollectionViewBinding/useSelectionController";
import { db, InCorabase } from "../recipes/recipe_harness";

// jsdom measures nothing: give the table a laptop-sized viewport.
jest.mock("react-use-measure", () => () => [() => undefined, { width: 1440, height: 900, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }]);

if (typeof globalThis.IntersectionObserver === "undefined") {
    class NoopIntersectionObserver {
        observe() { /* nothing scrolls in jsdom */ }
        unobserve() { /* nothing scrolls in jsdom */ }
        disconnect() { /* nothing scrolls in jsdom */ }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { value: NoopIntersectionObserver, configurable: true });
}

/**
 * `onRowClick` is handed the row the server sends and its id, by whatever
 * draws the row. `onEntityClick`, which it replaced in the tables, goes on
 * being handed the admin's view model of the record.
 */
const posts: AdminCollection = {
    slug: "posts",
    name: "Posts",
    singularName: "Post",
    properties: {
        id: { type: "number", name: "Id", isId: true },
        title: { type: "string", name: "Title" },
        at: { type: "date", name: "At" }
    }
};
/** A click in a table whose cells are edited in place picks the cell. */
const READ_ONLY: AdminCollection = { ...posts, inlineEditing: false, defaultViewMode: "table" };
const AT = "2026-01-02T03:04:05.000Z";
const ROW = { id: 1, title: "Hello world", at: AT };

let warned: string[];
beforeEach(() => {
    resetDeprecationWarningsForTests();
    warned = [];
    jest.spyOn(console, "warn").mockImplementation(message => {
        if (String(message).startsWith("[Corabase] Deprecated")) warned.push(String(message));
    });
    db.rows.posts = [{ ...ROW }];
});
afterEach(() => {
    jest.restoreAllMocks();
});

type Clicks = Pick<React.ComponentProps<typeof CollectionTableBinding>, "onRowClick" | "onEntityClick">;
const COLUMNS: VirtualTableColumn[] = [{ key: "title", title: "Title", width: 200 }];

function Table(clicks: Clicks) {
    const tableController = useDataTableController({ path: "posts", collection: posts, updateUrl: false });
    const selectionController = useEntitySelectionController();
    return <CollectionTableBinding {...clicks} tableController={tableController} selectionController={selectionController}
        properties={posts.properties} enablePopupIcon={false} inlineEditing={false} displayedColumnIds={[{ key: "title", disabled: false }]}/>;
}

function Bare(clicks: Clicks) {
    const tableController = useDataTableController({ path: "posts", collection: posts, updateUrl: false });
    return <SelectableTable {...clicks} tableController={tableController} columns={COLUMNS}
        cellRenderer={({ rowData }) => <i>{String(rowData?.values.title)}</i>}/>;
}

function Cards(clicks: Clicks) {
    const tableController = useDataTableController({ path: "posts", collection: posts, updateUrl: false });
    return <CollectionCardViewBinding {...clicks} tableController={tableController} collection={posts}/>;
}

async function click(element: React.ReactElement, slots?: AnySlotContribution[]): Promise<void> {
    render(<InCorabase slots={slots}><CollectionScopeProvider collection={posts}>{element}</CollectionScopeProvider></InCorabase>);
    fireEvent.click(await screen.findByText("Hello world", undefined, { timeout: 10_000 }));
}

describe.each<[string, (clicks: Clicks) => React.JSX.Element]>([
    ["CollectionTableBinding", Table],
    ["SelectableTable", Bare],
    ["CollectionCardViewBinding", Cards]
])("a click in %s", (owner, Part) => {
    it("hands onRowClick the row and its id", async () => {
        const onRowClick = jest.fn();
        await click(<Part onRowClick={onRowClick}/>);
        expect(onRowClick.mock.calls).toEqual([[ROW, "1"]]);
        expect(warned).toEqual([]);
    });

    it("hands onEntityClick what it always did, with one warning", async () => {
        const onEntityClick = jest.fn();
        await click(<Part onEntityClick={onEntityClick}/>);
        expect(onEntityClick.mock.calls).toEqual([[expect.objectContaining({ id: 1, path: "posts", values: expect.objectContaining({ title: "Hello world" }) })]]);
        expect(warned).toEqual([`[Corabase] Deprecated: \`onEntityClick\` of \`${owner}\` is deprecated; use \`onRowClick\` instead.`]);
    });

    it("calls the new one where both are given", async () => {
        const onRowClick = jest.fn();
        const onEntityClick = jest.fn();
        await click(<Part onRowClick={onRowClick} onEntityClick={onEntityClick}/>);
        expect(onRowClick).toHaveBeenCalledTimes(1);
        expect(onEntityClick).not.toHaveBeenCalled();
    });
});

describe("a click in a panel", () => {
    it.each(["table", "list", "cards"] as const)("hands onRowClick the row and its id from its %s", async defaultViewMode => {
        const onRowClick = jest.fn();
        await click(<CollectionPanel collection={{ ...READ_ONLY, defaultViewMode }} onRowClick={onRowClick}/>);
        expect(onRowClick.mock.calls).toEqual([[ROW, "1"]]);
    });

    it("reaches it through a table of the app's that calls either", async () => {
        const onRowClick = jest.fn();
        const adminRow: AdminRow = { id: 1, path: "posts", values: { id: 1, title: "Hello world", at: new Date(AT) } };
        const slots: AnySlotContribution[] = [{
            slot: "collection.table",
            Component: ({ onRowClick, onEntityClick }) => <>
                <button onClick={() => onRowClick?.(ROW, "1")}>new</button>
                <button onClick={() => onEntityClick?.(adminRow)}>old</button>
            </>
        }];
        render(<InCorabase slots={slots}><CollectionPanel collection={READ_ONLY} onRowClick={onRowClick}/></InCorabase>);
        fireEvent.click(await screen.findByText("new", undefined, { timeout: 10_000 }));
        fireEvent.click(await screen.findByText("old"));
        expect(onRowClick.mock.calls).toEqual([[ROW, "1"], [ROW, "1"]]);
        expect(warned).toEqual(["[Corabase] Deprecated: `onEntityClick` of `collection.table` is deprecated; use `onRowClick` instead."]);
    });

    it("says nothing for a wrapper that hands on what it was handed", async () => {
        const onRowClick = jest.fn();
        await click(<CollectionPanel collection={READ_ONLY} onRowClick={onRowClick}/>, [
            { slot: "collection.table", Component: ({ OriginalComponent, ...props }) => <section aria-label="wrapped"><OriginalComponent {...props}/></section> }
        ]);
        expect(screen.getByLabelText("wrapped")).toBeTruthy();
        expect(onRowClick.mock.calls).toEqual([[ROW, "1"]]);
        expect(warned).toEqual([]);
    });
});
