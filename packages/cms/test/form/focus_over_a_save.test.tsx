/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, AdminRow, FieldProps } from "@corabase/cms-types";

/**
 * A field that is being typed in keeps the focus over a save.
 *
 * The form's own fields stay as they are. An app's field can disable itself
 * while the form is submitting, and a browser takes the focus from a disabled
 * field: after ⌘S nothing had it, what was typed next went nowhere, and a
 * screen reader was sent back to the top of the page.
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

/** An app's own field, disabled while the form is submitting. */
function OwnField({ value, setValue, isSubmitting }: FieldProps) {
    return <input aria-label="Own" value={String(value ?? "")} disabled={isSubmitting} onChange={event => setValue(event.target.value)}/>;
}

const collection: AdminCollection = {
    slug: "products",
    name: "Products",
    properties: { title: { type: "string", name: "Title" }, own: { type: "string", name: "Own", admin: { Field: OwnField } } }
};

let formex: FormexController<Values>;
let finish: (outcome: "saved" | "refused") => void;

function Live() {
    formex = useFormex<Values>();
    return null;
}

function open() {
    const stored: AdminRow<Values> = { id: "1", path: "products", values: { title: "Lamp", own: "Lamp" } };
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
const own = () => screen.getByLabelText<HTMLInputElement>("Own");

/** Type in a field and press ⌘S, up to where the server has the write. */
async function typeAndSaveIn(field: () => HTMLInputElement) {
    field().focus();
    await act(async () => { fireEvent.change(field(), { target: { value: "Lamp 2" } }); });
    await act(async () => { fireEvent.keyDown(field(), { key: "s", metaKey: true }); });
    await waitFor(() => expect(formex.isSubmitting).toBe(true));
}

async function typeAndSave() {
    await typeAndSaveIn(own);
    expect(own().disabled).toBe(true);
    // jsdom leaves the focus on a disabled field, and has no way to blur one. A browser takes it.
    screen.getByLabelText("Elsewhere").focus();
    screen.getByLabelText("Elsewhere").blur();
    expect(document.activeElement).toBe(document.body);
}

describe("the focus over a save", () => {
    it("is not taken from a field of the form", async () => {
        open();
        await typeAndSaveIn(title);
        expect(title().disabled).toBe(false);
        expect(document.activeElement).toBe(title());
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(formex.isSubmitting).toBe(false));
        expect(document.activeElement).toBe(title());
    });

    it("is not given back to a field the user left meanwhile", async () => {
        open();
        await typeAndSaveIn(title);
        title().blur();
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(formex.isSubmitting).toBe(false));
        expect(document.activeElement).toBe(document.body);
    });

    it.each(["saved", "refused"] as const)("goes back to the field when the write is %s", async (outcome) => {
        open();
        await typeAndSave();
        await act(async () => { finish(outcome); });
        await waitFor(() => expect(own().disabled).toBe(false));
        expect(document.activeElement).toBe(own());
    });

    it("goes back to the field from the panel around the form, which takes a lost focus", async () => {
        open();
        await typeAndSave();
        screen.getByRole("dialog").focus();
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(own().disabled).toBe(false));
        expect(document.activeElement).toBe(own());
    });

    it("stays where the user moved it meanwhile", async () => {
        open();
        await typeAndSave();
        screen.getByLabelText("Elsewhere").focus();
        await act(async () => { finish("saved"); });
        await waitFor(() => expect(own().disabled).toBe(false));
        expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
    });
});
