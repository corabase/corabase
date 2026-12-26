/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { RowRelation, type AdminCollection, type AdminRow, type Relation } from "@corabase/cms-types";
import type { RelationItem } from "../../src/components/RelationSelector";

/**
 * What the picker does before it has read the records its value holds, and
 * when it could not read the list to pick from.
 */

const company = (id: string): AdminRow => ({ id, path: "companies", values: { name: `company ${id}` } });
const option = (id: string): RelationItem => ({ id, label: `option ${id}`, data: company(id), relation: new RowRelation(id, "companies") });

const list: { items: RelationItem[], error?: Error } = { items: [] };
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

function openList() {
    const trigger = document.querySelector("[data-relation-selector-trigger]");
    if (!trigger) throw new Error("the picker has no trigger");
    fireEvent.click(trigger);
}
const shown = () => screen.queryAllByTestId("preview").map(node => node.textContent);

describe("a relation picker still reading the records it holds", () => {

    const emitted = jest.fn<(ids: (string | number)[]) => void>();
    function Field() {
        const [value, setValue] = useState<RowRelation[]>(["1", "2"].map(id => new RowRelation(id, "companies")));
        return <RelationSelector relation={relation} value={value} onValueChange={next => {
            const relations = Array.isArray(next) ? next : next ? [next] : [];
            emitted(relations.map(held => held.id));
            setValue(relations);
        }}/>;
    }
    beforeEach(() => { emitted.mockClear(); });

    it("adds a pick to the held ones, and shows them all once read", async () => {
        list.items = [option("3"), option("4")];
        render(<Field/>);
        openList();
        fireEvent.click(screen.getByText("option 3"));
        fireEvent.click(screen.getByText("option 4"));
        expect(emitted.mock.calls).toEqual([[["1", "2", "3"]], [["1", "2", "3", "4"]]]);

        await act(async () => answer());
        expect(shown()).toEqual(["1", "2", "3", "4"]);
    });

    it("unticks a held one, and keeps the other", () => {
        list.items = [option("1"), option("3")];
        render(<Field/>);
        openList();
        fireEvent.click(screen.getByText("option 1"));
        expect(emitted.mock.calls).toEqual([[["2"]]]);
    });

    it("adds a record created from the picker to the held ones", () => {
        render(<Field/>);
        openList();
        fireEvent.click(screen.getByText("add_specific:Company"));
        act(() => sidePanelOpen.mock.calls[0][0].onSaved({ row: { name: "new" }, id: "5" }));
        expect(emitted.mock.calls).toEqual([[["1", "2", "5"]]]);
    });
});

describe("a relation picker of one record, whose value changes before it is read", () => {

    const one: Relation = { kind: "belongsTo", target: () => companies };
    const reading = () => screen.queryAllByText("Loading...").length > 0;
    let hold: (id: string) => void = () => undefined;
    function Field() {
        const [value, setValue] = useState<RowRelation>(new RowRelation("1", "companies"));
        hold = id => setValue(new RowRelation(id, "companies"));
        return <RelationSelector relation={one} value={value} onValueChange={next => {
            if (next && !Array.isArray(next)) setValue(next);
        }}/>;
    }

    it("shows a record picked meanwhile, not a spinner", async () => {
        list.items = [option("3")];
        render(<Field/>);
        expect(reading()).toBe(true);
        openList();
        // A single picker lists its records as previews, not by label.
        const listed = document.querySelector("[cmdk-item]");
        if (!listed) throw new Error("the list holds no record");
        await act(async () => { fireEvent.click(listed); });
        expect(reading()).toBe(false);
        expect(shown()).toEqual(["3"]);

        await act(async () => answer());
        expect(shown()).toEqual(["3"]);
    });

    it("shows the record it had, when the change is undone meanwhile", async () => {
        render(<Field/>);
        await act(async () => answer());
        expect(shown()).toEqual(["1"]);

        await act(async () => hold("2"));
        expect(reading()).toBe(true);
        await act(async () => hold("1"));
        expect(reading()).toBe(false);
        expect(shown()).toEqual(["1"]);
    });
});

describe("a relation picker whose list failed to load", () => {

    it("says so, instead of calling the collection empty", () => {
        list.error = new Error("503 upstream");
        render(<RelationSelector relation={relation} value={[]}/>);
        openList();
        expect(screen.getByRole("alert").textContent).toBe("error_loading_data_message:503 upstream");
        expect(screen.queryByText("No Companies yet.")).toBeNull();
    });

    it("says so above the options of the read before it, when a search fails", () => {
        list.items = [option("1"), option("2")];
        list.error = new Error("503 upstream");
        render(<RelationSelector relation={relation} value={[]}/>);
        openList();
        expect(screen.getByRole("alert").textContent).toBe("error_loading_data_message:503 upstream");
        expect(screen.queryByText("option 1")).not.toBeNull();
    });
});
