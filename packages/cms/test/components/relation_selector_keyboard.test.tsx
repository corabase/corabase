/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RowRelation, type AdminCollection, type AdminRow, type Relation } from "@corabase/cms-types";
import type { RelationItem } from "../../src/components/RelationSelector";

/**
 * The relation picker from the keyboard.
 *
 * The X on a picked record and the arrow that opens it were an icon and a
 * `div` inside the trigger, which is a button, and the list's Clear was a
 * `div`: no tab stop on any. Closing the list dropped the focus on the page.
 */

const company = (id: string): AdminRow => ({ id, path: "companies", values: { name: `company ${id}` } });
const option = (id: string): RelationItem => ({ id, label: `option ${id}`, data: company(id), relation: new RowRelation(id, "companies") });

const list: { items: RelationItem[], itemsSearch: string, error?: Error } = { items: [], itemsSearch: "" };
let answer: () => void = () => undefined;
const find = jest.fn((params: { where: { id: [string, string[]] } }) => new Promise(resolve => {
    answer = () => resolve({ data: params.where.id[1].map(company), meta: { hasMore: false } });
}));
const sidePanelOpen = jest.fn<(props: { onSaved: (saved: { row: Record<string, unknown>, id: string }) => void }) => void>();

jest.mock("../../src/hooks/useSidePanel", () => ({
    useSidePanel: () => ({ open: sidePanelOpen, close: () => undefined, replace: () => undefined })
}));
jest.mock("../../src/components/EntityPreviewBinding", () => ({
    EntityPreviewBindingData: ({ entity }: { entity: AdminRow }) => <div data-testid="preview">{String(entity.id)}</div>,
    EntityPreviewContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
}));
jest.mock("@corabase/app", () => ({
    useData: () => ({ table: () => ({ find }) }),
    usePermissions: () => ({ canCreate: () => true }),
    useTranslation: () => ({
        t: (key: string, options?: { name?: string, message?: string }) => [key, options?.name ?? options?.message].filter(Boolean).join(":")
    }),
    useRelationSelector: () => ({
        items: list.items,
        itemsSearch: list.itemsSearch,
        isLoading: false,
        hasMore: false,
        error: list.error,
        search: () => undefined,
        loadMore: () => undefined,
        entityToRelationItem: (entity: AdminRow, relation: RowRelation) => ({ id: entity.id, label: String(entity.id), data: entity, relation })
    }),
    getTitlePropertyKey: () => "name",
    adminRowOfRow: (row: Record<string, unknown>, id: string, path: string) => ({ id, path, values: row })
}));

import { RelationSelector } from "../../src/components/RelationSelector";

beforeAll(() => {
    // jsdom has no layout, pointer capture or scrolling.
    class NoopResizeObserver {
        observe() { /* no layout in jsdom */ }
        unobserve() { /* no layout in jsdom */ }
        disconnect() { /* no layout in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
    Object.assign(Element.prototype, {
        hasPointerCapture: () => false,
        setPointerCapture: () => undefined,
        releasePointerCapture: () => undefined,
        scrollIntoView: () => undefined
    });
});

beforeEach(() => {
    list.items = [];
    list.itemsSearch = "";
    list.error = undefined;
    find.mockClear();
    sidePanelOpen.mockClear();
});

const companies: AdminCollection = {
    slug: "companies",
    name: "Companies",
    singularName: "Company",
    properties: { name: { type: "string", name: "Name" } }
};
const relation: Relation = { kind: "manyToMany", target: () => companies };

const trigger = () => {
    const element = document.querySelector<HTMLElement>("[data-relation-selector-trigger]");
    if (!element) throw new Error("the picker has no trigger");
    return element;
};
const button = (name: string) => screen.getByRole("button", { name });

function Field({ initial, multiple, inspector }: { initial: string[], multiple: boolean, inspector?: boolean }) {
    const [value, setValue] = useState<RowRelation[]>(initial.map(id => new RowRelation(id, "companies")));
    return <RelationSelector
        relation={multiple ? relation : { kind: "belongsTo", target: () => companies }}
        inspector={inspector}
        value={multiple ? value : value[0]}
        onValueChange={next => setValue(Array.isArray(next) ? next : next ? [next] : [])}/>;
}
async function show(field: React.ReactElement) {
    render(field);
    await act(async () => answer());
}

describe("what a relation field holds", () => {

    it.each([false, true])("is taken off with a button named after it (inspector: %s)", async (inspector) => {
        await show(<Field initial={["1", "2"]} multiple inspector={inspector}/>);
        const remove = button("remove 1");
        expect(remove.tabIndex).toBe(0);
        expect(trigger().contains(remove)).toBe(false);
        expect(trigger()).toBe(button("1 2"));

        remove.focus();
        fireEvent.click(remove);
        expect(screen.queryByRole("button", { name: "remove 1" })).toBeNull();
        expect(button("remove 2")).toBeTruthy();
        // The list did not open, and the focus did not go with the chip.
        expect(trigger().getAttribute("aria-expanded")).toBe("false");
        expect(document.activeElement).toBe(trigger());
    });

    it("is opened with a button beside the trigger", async () => {
        await show(<Field initial={["1"]} multiple={false}/>);
        const open = button("relation_open_record");
        expect(open.tabIndex).toBe(0);
        expect(trigger().contains(open)).toBe(false);
        fireEvent.click(open);
        expect(sidePanelOpen).toHaveBeenCalledTimes(1);
        expect(trigger().getAttribute("aria-expanded")).toBe("false");
    });

    it("opens the list when pressed, as the trigger does, and closes it again", async () => {
        await show(<Field initial={["1", "2"]} multiple/>);
        for (const expanded of ["true", "false"]) {
            fireEvent.mouseDown(screen.getAllByTestId("preview")[0]);
            fireEvent.click(screen.getAllByTestId("preview")[0]);
            expect(trigger().getAttribute("aria-expanded")).toBe(expanded);
        }
    });
});

describe("the list of a relation field", () => {

    it("is cleared with a button", async () => {
        await show(<Field initial={["1", "2"]} multiple/>);
        fireEvent.click(trigger());
        const clear = button("clear");
        expect(clear.tabIndex).toBe(0);
        fireEvent.click(clear);
        expect(screen.queryAllByTestId("preview")).toEqual([]);
    });

    it("gives the focus back to the field when Escape closes it", async () => {
        await show(<Field initial={["1", "2"]} multiple/>);
        fireEvent.click(trigger());
        const search = await waitFor(() => {
            const input = document.querySelector<HTMLInputElement>("[data-relation-selector-content] input");
            if (!input) throw new Error("the list is not open");
            return input;
        });
        act(() => search.focus());
        fireEvent.keyDown(search, { key: "Escape" });
        await waitFor(() => expect(document.activeElement).toBe(trigger()));
    });
});

describe("the search box of the list", () => {
    const box = () => screen.getByRole("combobox");
    const active = () => document.querySelector("[role=option][aria-selected=true]")?.getAttribute("data-value");

    it("has the first row found under Enter", async () => {
        list.items = [option("1"), option("2")];
        const picked = jest.fn();
        const field = () => <RelationSelector relation={{ kind: "belongsTo", target: () => companies }} aria-label="Employer" onValueChange={picked}/>;
        const { rerender } = render(field());
        await act(async () => { fireEvent.click(trigger()); });
        await waitFor(() => expect(active()).toBe("1"));

        // The rows found arrive after the text, in place of the ones listed.
        await act(async () => { fireEvent.change(box(), { target: { value: "nine" } }); });
        // Until they do, Enter takes none of the rows of the search before.
        await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
        expect(picked).not.toHaveBeenCalled();
        list.items = [option("9"), option("1"), option("90")];
        list.itemsSearch = "nine";
        await act(async () => { rerender(field()); });
        await waitFor(() => expect(active()).toBe("9"));

        // One reached with the arrows is kept while more are listed.
        await act(async () => { fireEvent.keyDown(box(), { key: "ArrowDown" }); });
        await act(async () => { fireEvent.keyDown(box(), { key: "ArrowDown" }); });
        list.items = [option("9"), option("1"), option("90"), option("91")];
        await act(async () => { rerender(field()); });
        expect(active()).toBe("90");

        await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
        expect(picked).toHaveBeenCalledWith(expect.objectContaining({ id: "90" }));
    });

    it("has a name", async () => {
        list.items = [option("1")];
        render(<RelationSelector relation={{ kind: "belongsTo", target: () => companies }}/>);
        await act(async () => { fireEvent.click(trigger()); });
        expect(screen.getByRole("combobox", { name: "search_ellipsis" })).toBeTruthy();
    });
});
