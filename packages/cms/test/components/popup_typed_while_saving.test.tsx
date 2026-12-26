/**
 * @jest-environment jsdom
 *
 * What is typed in a cell's popup while its save is on the way.
 *
 * The field was disabled for as long as the save took, and the popup closed
 * when it was stored: the letters typed meanwhile went nowhere.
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

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useSnackbarController: () => ({ open: () => undefined, close: () => undefined }),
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

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const pressSave = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "save" })); });

async function open() {
    const writes: { value: unknown; land: () => void; refuse: (e: Error) => void }[] = [];
    const onClose = jest.fn();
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
                        onCellValueChange={({ value }) => new Promise<void>((land, refuse) => { writes.push({ value, land, refuse }); })}
                        container={document.body}
                        entity={entity}/>
                </CustomizationControllerContext.Provider>
            </AuthControllerContext.Provider>
        </CorabaseI18nProvider>
    );
    await act(async () => undefined);
    return { writes, onClose };
}

describe("what is typed in a cell's popup while it saves", () => {

    it("stays in the popup, which stays open, and is saved next", async () => {
        const { writes, onClose } = await open();
        type("b");
        await pressSave();
        expect(box().disabled).toBe(false);
        type("bc");
        await pressSave();
        expect(writes.map(({ value }) => value)).toEqual(["b"]);
        await act(async () => writes[0].land());
        expect(onClose).not.toHaveBeenCalled();
        expect(box().value).toBe("bc");

        await pressSave();
        expect(writes.map(({ value }) => value)).toEqual(["b", "bc"]);
        await act(async () => writes[1].land());
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("is written when it is what the popup opened with", async () => {
        const { writes } = await open();
        type("b");
        await pressSave();
        type("a");
        await act(async () => writes[0].land());
        await pressSave();
        expect(writes.map(({ value }) => value)).toEqual(["b", "a"]);
    });

    it("stays when the save is refused", async () => {
        const { writes, onClose } = await open();
        type("b");
        await pressSave();
        type("bc");
        await act(async () => writes[0].refuse(new Error("no")));
        expect(box().value).toBe("bc");
        expect(onClose).not.toHaveBeenCalled();
    });

    it("closes when nothing was typed", async () => {
        const { writes, onClose } = await open();
        type("b");
        await pressSave();
        await act(async () => writes[0].land());
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
