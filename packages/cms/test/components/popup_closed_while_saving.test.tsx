/**
 * @jest-environment jsdom
 *
 * A cell's popup closed while its save is on the way.
 *
 * Refused then, the save had nowhere to say so, and what was entered was lost
 * unsaid. Stored, it closed whichever popup was open by that time.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

const toasts: { message: React.ReactNode }[] = [];

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useSnackbarController: () => ({ open: (toast: (typeof toasts)[number]) => toasts.push(toast), close: () => undefined }),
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

const collection: AdminCollection<Row> = { slug: "items", name: "Items", properties: { code: { type: "string", name: "Code" } } };
const entity: AdminRow<Row> = { id: "1", path: "items", values: { code: "a" } };

const asksBeforeClosing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

async function saveAndClose() {
    let answer: { land: () => void; refuse: (e: Error) => void } | undefined;
    const onClose = jest.fn();
    const view = render(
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
                        onCellValueChange={() => new Promise<void>((land, refuse) => { answer = { land, refuse }; })}
                        container={document.body}
                        entity={entity}/>
                </CustomizationControllerContext.Provider>
            </AuthControllerContext.Provider>
        </CorabaseI18nProvider>
    );
    await act(async () => undefined);
    expect(asksBeforeClosing()).toBe(false);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "b" } });
    expect(asksBeforeClosing()).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "save" })); });
    view.unmount();
    expect(asksBeforeClosing()).toBe(true);
    if (!answer) throw new Error("nothing was saved");
    return { answer, onClose };
}

describe("a cell's popup closed while it saves", () => {

    it("says that the save was refused", async () => {
        const { answer } = await saveAndClose();
        await act(async () => { answer.refuse(new Error("no right to write")); });
        expect(toasts).toMatchObject([{ message: "Code: no right to write" }]);
        expect(asksBeforeClosing()).toBe(false);
    });

    it("does not close the popup opened since", async () => {
        const { answer, onClose } = await saveAndClose();
        await act(async () => { answer.land(); });
        expect(onClose).not.toHaveBeenCalled();
        expect(asksBeforeClosing()).toBe(false);
    });
});
