/**
 * @jest-environment jsdom
 *
 * An inline edit of one key inside a map saves the whole map.
 *
 * A map with `admin.spreadChildren` shows each child as its own column, so a
 * cell edit arrives with a dotted key: `address.street`. The payload was built
 * as `setIn({}, "address.street", value)` — `{ address: { street } }` — and the
 * map is one jsonb column, which a PATCH replaces whole: `city` was erased.
 *
 * The popup editor for the same cell read the value as `values["address.street"]`,
 * a key that does not exist on nested form values, so it saved `undefined` and
 * reported success.
 *
 * The whole map is built from the row the cell was rendered with. The cell's
 * memo compared only its own value, so a row read back with a sibling key
 * changed (`address.city`, edited in the next column) never reached the
 * `address.street` cell, and its next edit sent the old city back.
 */
import React from "react";
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { AdminCollection, CorabaseContext, SelectedCellProps, StringProperty, AdminRow } from "@corabase/cms-types";
import type { DataCollectionTableController, OnCellValueChangeParams } from "@corabase/app";
import type { PropertyFieldBindingProps } from "../../src/types/fields";

// jsdom has no ResizeObserver; the popup observes its own size to stay on screen.
if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

type SaveCall = { values: Record<string, unknown>; previousValues?: Record<string, unknown> };
const saves: SaveCall[] = [];
/** When the server answers a save: at once, unless a test holds it back. */
const mockAnswer: { promise: Promise<void> } = { promise: Promise.resolve() };

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        saveRowWithCallbacks: async (props: SaveCall & { entityId: string; afterSave?: (saved: AdminRow<Record<string, unknown>>) => void }) => {
            saves.push({ values: props.values, previousValues: props.previousValues });
            await mockAnswer.promise;
            props.afterSave?.({ id: props.entityId, path: "customers", values: { ...props.previousValues, ...props.values } });
        },
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useTranslation: () => jest.requireActual<typeof import("../helpers/english")>("../helpers/english").english
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
/** What the user puts in the popup's field. */
const mockEdit: { value: unknown } = { value: undefined };
jest.mock("../../src/form", () => ({
    PropertyFieldBinding: ({ propertyKey, context }: PropertyFieldBindingProps<Record<string, unknown>>) =>
        <button type="button" onClick={() => context.setFieldValue(propertyKey, mockEdit.value)}>Edit</button>,
    zodToFormErrors: () => ({})
}));

import { useCollectionInlineEditor } from "../../src/components/CollectionViewBinding/hooks/useCollectionInlineEditor";
import { PopupFormFieldInternal } from "../../src/components/CollectionTableBinding/internal/popup_field/PopupFormField";
import { PropertyTableCell } from "../../src/components/CollectionTableBinding/PropertyTableCell";
import { SelectableTableContext } from "../../src/components/SelectableTable/SelectableTableContext";
import { fakeCorabaseContext, fakeCorabaseData } from "../helpers/fakes";

type Customer = { address: { street: string; city: string }; tags?: string[] };

const collection: AdminCollection<Customer> = {
    slug: "customers",
    name: "Customers",
    properties: {
        address: {
            type: "map",
            admin: { spreadChildren: true },
            properties: { street: { type: "string" }, city: { type: "string" } }
        },
        tags: { type: "array", of: { type: "string" } }
    }
};

const entity: AdminRow<Customer> = {
    id: "1",
    path: "customers",
    values: { address: { street: "Old St", city: "Berlin" }, tags: ["a", "b"] }
};

describe("inline editing a key inside a map", () => {

    beforeEach(() => {
        saves.length = 0;
    });

    const editCell = async (propertyKey: string, value: unknown) => {
        const { result } = renderHook(() => useCollectionInlineEditor<Customer>({
            path: "customers",
            collection,
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext()
        }));
        await act(async () => {
            await result.current.onValueChange({
                value,
                propertyKey,
                onValueUpdated: () => undefined,
                setError: () => undefined,
                data: entity
            } satisfies OnCellValueChangeParams<unknown, AdminRow<Customer>>);
        });
    };

    it("sends the whole map, with the untouched keys in it", async () => {
        await editCell("address.street", "New St 1");
        expect(saves).toHaveLength(1);
        expect(saves[0].values).toEqual({ address: { street: "New St 1", city: "Berlin" } });
    });

    it("sends the whole array for an edit of one of its items", async () => {
        await editCell("tags[1]", "c");
        expect(saves[0].values).toEqual({ tags: ["a", "c"] });
    });

    it("still sends just the column for a top-level key", async () => {
        await editCell("tags", ["x"]);
        expect(saves[0].values).toEqual({ tags: ["x"] });
    });

    // The table reads the row again a moment after a save. Until then its own
    // value of the map is the one before the save.
    it("edits of two keys, the second after the first is saved but not read back, keep both", async () => {
        const { result } = renderHook(() => useCollectionInlineEditor<Customer>({
            path: "customers",
            collection,
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext()
        }));
        const edit = (propertyKey: string, value: unknown, data = entity) => act(async () => {
            await result.current.onValueChange({
                value,
                propertyKey,
                onValueUpdated: () => undefined,
                setError: () => undefined,
                data
            } satisfies OnCellValueChangeParams<unknown, AdminRow<Customer>>);
        });
        await edit("address.street", "New St 1");
        await edit("address.city", "Paris");
        expect(saves[1].values).toEqual({ address: { street: "New St 1", city: "Paris" } });
        // Read again, the row is what counts: somebody else may have changed it.
        await edit("address.city", "Rome", { ...entity, values: { address: { street: "Theirs", city: "Paris" } } });
        expect(saves[2].values).toEqual({ address: { street: "Theirs", city: "Rome" } });
    });

    // Built from the row as it was, the second save put the street back.
    it("edits of two keys, the second before the first is saved, keep both", async () => {
        let answer: () => void = () => undefined;
        mockAnswer.promise = new Promise(resolve => { answer = resolve; });
        const { result } = renderHook(() => useCollectionInlineEditor<Customer>({
            path: "customers",
            collection,
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext()
        }));
        const edit = (propertyKey: string, value: unknown) => result.current.onValueChange({
            value,
            propertyKey,
            onValueUpdated: () => undefined,
            setError: () => undefined,
            data: entity
        });
        const street = edit("address.street", "New St");
        const city = edit("address.city", "Munich");
        expect(saves).toHaveLength(1);
        answer();
        await act(async () => { await Promise.all([street, city]); });
        expect(saves.map(save => save.values)).toEqual([
            { address: { street: "New St", city: "Berlin" } },
            { address: { street: "New St", city: "Munich" } }
        ]);
        mockAnswer.promise = Promise.resolve();
    });

    it("sends the newest of the values that waited for the one before", async () => {
        let answer: () => void = () => undefined;
        mockAnswer.promise = new Promise(resolve => { answer = resolve; });
        const { result } = renderHook(() => useCollectionInlineEditor<Customer>({
            path: "customers",
            collection,
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext()
        }));
        const written = ["a", "b", "c"].map(tag => result.current.onValueChange({
            value: [tag],
            propertyKey: "tags",
            onValueUpdated: () => undefined,
            setError: () => undefined,
            data: entity
        }));
        answer();
        await act(async () => { await Promise.all(written); });
        expect(saves.map(save => save.values)).toEqual([{ tags: ["a"] }, { tags: ["c"] }]);
        mockAnswer.promise = Promise.resolve();
    });

    it("the popup editor saves the value at the nested key", async () => {
        mockEdit.value = "New St";
        const onCellValueChange = jest.fn<(params: OnCellValueChangeParams<unknown, Customer>) => void>();
        render(
            <PopupFormFieldInternal<Customer>
                tableKey="t"
                entityId="1"
                propertyKey={"address.street"}
                collection={collection}
                path="customers"
                open={true}
                onClose={() => undefined}
                onCellValueChange={onCellValueChange}
                container={document.body}
                entity={entity}/>
        );
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Edit" }));
        });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Save" }));
        });
        expect(onCellValueChange).toHaveBeenCalledTimes(1);
        expect(onCellValueChange.mock.calls[0][0].value).toBe("New St");
        expect(onCellValueChange.mock.calls[0][0].propertyKey).toBe("address.street");
    });

    it("a spread child cell builds the map from the row as it is now, not as it last saw it", async () => {
        let selected: SelectedCellProps | undefined;
        const listeners = new Set<() => void>();
        const store = {
            getEntity: () => selected,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
            select: (cell?: SelectedCellProps) => {
                selected = cell;
                listeners.forEach((listener) => listener());
            }
        };
        const streetProperty: StringProperty = { type: "string", name: "Street" };

        function StreetCell({ row }: { row: AdminRow<Customer> }) {
            const { onValueChange } = useCollectionInlineEditor<Customer>({
                path: "customers",
                collection,
                dataClient: fakeCorabaseData(),
                context: fakeCorabaseContext()
            });
            const controller: DataCollectionTableController<Record<string, unknown>> = {
                selectionStore: store,
                select: store.select,
                onValueChange,
                size: "m"
            };
            return <SelectableTableContext.Provider value={controller}>
                <PropertyTableCell propertyKey={"address.street"}
                    columnIndex={1}
                    align={"left"}
                    value={row.values.address.street}
                    readonly={false}
                    property={streetProperty}
                    height={40}
                    width={200}
                    adminRow={row}
                    path={"customers"}
                    disabled={false}/>
            </SelectableTableContext.Provider>;
        }

        const view = render(<StreetCell row={{ id: "1", path: "customers", values: { address: { street: "Old St", city: "Berlin" } } }}/>);
        // The city cell was edited and saved; the row is read back with the
        // new city and the street untouched.
        view.rerender(<StreetCell row={{ id: "1", path: "customers", values: { address: { street: "Old St", city: "Munich" } } }}/>);

        act(() => store.select({
            propertyKey: "address.street",
            entityPath: "customers",
            id: "1",
            cellRect: new DOMRect(0, 0, 200, 40),
            width: 200,
            height: 40
        }));
        const editor = screen.getByRole("textbox");
        fireEvent.change(editor, { target: { value: "New St" } });
        await act(async () => {
            fireEvent.blur(editor);
        });

        expect(saves).toHaveLength(1);
        expect(saves[0].values).toEqual({ address: { street: "New St", city: "Munich" } });
        expect(saves[0].previousValues).toEqual({ address: { street: "Old St", city: "Munich" } });
    });
});
