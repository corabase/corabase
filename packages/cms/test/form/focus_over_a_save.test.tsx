/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * A field that is being typed in keeps the focus over a save.
 *
 * The fields are disabled while a save is under way, and a browser takes the
 * focus from a disabled field. After ⌘S nothing had it: what was typed next
 * went nowhere, and a screen reader was sent back to the top of the page.
 */

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

Object.assign(global, { ResizeObserver: ResizeObserverStub });
Element.prototype.scrollIntoView = () => undefined;

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useStorageSource: () => ({}),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, rowActions: [], rowViews: [], resolvedSlots: [], locale: "en" }),
        useAuthController: () => ({ user: { uid: "u1" } }),
        useSnackbarController: () => ({ open: () => undefined })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { AuthControllerContext, CorabaseI18nProvider, CustomizationControllerContext } from "@corabase/app";
import { useFormex, type FormexController } from "@corabase/forms";
import { AdminRowForm } from "../../src/form/EntityForm";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";
import { rowOf, saving } from "../helpers/form_rows";

type Values = Record<string, unknown>;

const collection: AdminCollection = {
    slug: "products",
    name: "Products",
    properties: { title: { type: "string", name: "Title" }, price: { type: "number", name: "Price" } }
};

let formex: FormexController<Values>;
let finish: (outcome: "saved" | "refused") => void;

function Live() {
    formex = useFormex<Values>();
    return null;
}

function open() {
    const stored: AdminRow<Values> = { id: "1", path: "products", values: { title: "Lamp", price: 12 } };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <div role="dialog" tabIndex={-1}>
        <input aria-label="Elsewhere"/>
        <AdminRowForm<Values>
            path="products"
            id="1"
            collection={collection}
            row={rowOf(stored)}
            initialStatus="existing"
            afterFields={<Live/>}
            onSubmit={saving((values: Values) => new Promise<AdminRow<Values>>((resolve, reject) => {
                finish = outcome => outcome === "saved"
                    ? resolve({ id: "1", path: "products", values: { ...stored.values, ...values } })
                    : reject(new Error("The server said no"));
            }))}
            computedInitialValues={stored.values}/>
        </div>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
}

const title = () => screen.getByLabelText<HTMLInputElement>("Title");

/** Type in the title and press ⌘S, up to where the server has the write. */
async function typeAndSave() {
    title().focus();
    await act(async () => { fireEvent.change(title(), { target: { value: "Lamp 2" } }); });
    await act(async () => { fireEvent.keyDown(title(), { key: "s", metaKey: true }); });
    await waitFor(() => expect(title().disabled).toBe(true));
    // jsdom leaves the focus on a disabled field, and has no way to blur one. A browser takes it.
    screen.getByLabelText("Elsewhere").focus();
    screen.getByLabelText("Elsewhere").blur();
    expect(document.activeElement).toBe(document.body);
}

describe("the focus over a save", () => {
    it.each(["saved", "refused"] as const)("goes back to the field when the write is %s", async (outcome) => {
        open();
        await typeAndSave();
        await act(async () => { finish(outcome); });
        await waitFor(() => expect(title().disabled).toBe(false));
        expect(document.activeElement).toBe(title());
    });

    it("goes back to the field from the panel around the form, which takes a lost focus", async () => {
        open();
        await typeAndSave();
        screen.getByRole("dialog").focus();
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(title().disabled).toBe(false));
        expect(document.activeElement).toBe(title());
    });

    it("stays where the user moved it meanwhile", async () => {
        open();
        await typeAndSave();
        screen.getByLabelText("Elsewhere").focus();
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(title().disabled).toBe(false));
        expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
    });
});
