/**
 * @jest-environment jsdom
 *
 * The close button stands out of the popup's corner. Opened from a cell at the
 * right edge, the popup was against the window's edge and the button cut off.
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react";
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

async function openAt(cellRect: DOMRect): Promise<HTMLElement> {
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
                        cellRect={cellRect}
                        open
                        onClose={() => undefined}
                        container={document.body}
                        entity={entity}/>
                </CustomizationControllerContext.Provider>
            </AuthControllerContext.Provider>
        </CorabaseI18nProvider>
    );
    await act(async () => undefined);
    const popup = screen.getByRole("button", { name: "close" }).closest<HTMLElement>(".fixed");
    if (!popup) throw new Error("no popup");
    return popup;
}

describe("a cell's popup at the edge of the window", () => {

    afterEach(() => { jest.restoreAllMocks(); });

    it("leaves room for its close button", async () => {
        jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 200));
        const popup = await openAt(new DOMRect(window.innerWidth - 100, 0, 100, 20));
        expect(parseFloat(popup.style.left) + 400).toBeLessThanOrEqual(window.innerWidth - 14);
        expect(parseFloat(popup.style.top)).toBeGreaterThanOrEqual(14);
    });
});
