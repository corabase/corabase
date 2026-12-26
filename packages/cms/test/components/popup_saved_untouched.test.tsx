/**
 * @jest-environment jsdom
 *
 * Save, in the popup a table cell opens, writes only what was edited in it.
 *
 * It wrote the value back whatever had happened to it: a numeric past 2^53
 * arrives rounded, so opening a list of numbers and pressing Save stored the
 * rounded ones, and a value the column trims was rewritten.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import type { OnCellValueChangeParams } from "@corabase/app";

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useTranslation: () => ({ t: (key: string) => key })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { AuthControllerContext, CorabaseI18nProvider, CustomizationControllerContext } from "@corabase/app";
import { PopupFormFieldInternal } from "../../src/components/CollectionTableBinding/internal/popup_field/PopupFormField";
import { fakeAuthController, fakeCustomization, fakeUser } from "../helpers/fakes";

type Row = { code: string };

const collection: AdminCollection<Row> = {
    slug: "items",
    name: "Items",
    properties: { code: { type: "string", name: "Code", validation: { trim: true } } }
};
const entity: AdminRow<Row> = { id: "1", path: "items", values: { code: "  kept  " } };

async function openPopup() {
    const written: unknown[] = [];
    const onClose = jest.fn();
    await act(async () => {
        render(
            <CorabaseI18nProvider>
                <AuthControllerContext.Provider value={fakeAuthController({ user: fakeUser() })}>
                    <CustomizationControllerContext.Provider value={fakeCustomization()}>
                        <PopupFormFieldInternal<Row>
                            tableKey="t"
                            entityId="1"
                            propertyKey="code"
                            collection={collection}
                            path="items"
                            open
                            onClose={onClose}
                            onCellValueChange={({ value }: OnCellValueChangeParams<unknown, unknown>) => { written.push(value); }}
                            container={document.body}
                            entity={entity}/>
                    </CustomizationControllerContext.Provider>
                </AuthControllerContext.Provider>
            </CorabaseI18nProvider>
        );
    });
    return { written, onClose };
}

const save = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "save" })); });

describe("Save in a cell's popup", () => {
    it("writes nothing when nothing was edited, and closes", async () => {
        const { written, onClose } = await openPopup();
        await save();
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(written).toEqual([]);
    });

    it("writes an edit", async () => {
        const { written, onClose } = await openPopup();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: " other " } });
        await save();
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(written).toEqual(["other"]);
    });
});
