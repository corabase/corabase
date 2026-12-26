/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * Text in a number field that is no number: `-`, `12e`, and in Firefox and
 * Safari any text, `1,5` with an English browser included.
 *
 * The browser hands such a text over as an empty one. The field took it for an
 * emptied box: a Save wrote NULL over the stored number and said it had saved,
 * with the text still on the screen.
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
let writes: Values[];

function Live() {
    formex = useFormex<Values>();
    return null;
}

function open(price: number | null) {
    writes = [];
    const stored: AdminRow<Values> = { id: "1", path: "products", values: { price } };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="products"
            id="1"
            collection={collection}
            row={rowOf(stored)}
            initialStatus="existing"
            afterFields={<Live/>}
            onSubmit={saving(async (values: Values) => {
                writes.push(values);
                return { id: "1", path: "products", values: { ...stored.values, ...values } };
            })}
            computedInitialValues={stored.values}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
}

const input = () => screen.getByLabelText<HTMLInputElement>("Price");
/** Type what a browser cannot read as a number: the box reads as empty, and says why. */
const typeNoNumber = () => act(async () => {
    Object.defineProperty(input(), "validity", { value: { badInput: true }, configurable: true });
    fireEvent.input(input(), { target: { value: "" } });
});
const typeText = (value: string) => act(async () => {
    Object.defineProperty(input(), "validity", { value: { badInput: false }, configurable: true });
    fireEvent.input(input(), { target: { value } });
});
const save = () => act(async () => { await formex.handleSubmit(); });
const reason = () => screen.queryByText("Must be a number");

describe("text in a number field that is no number", () => {
    it.each([
        { half: "-", then: "-0", more: "-05", reads: -5 },
        { half: "1e", then: "1e1", more: "1e12", reads: 1e12 }
    ])("keeps the text once it is a number: $then", async ({ then, more, reads }) => {
        // The number reached the field a render after the half typed text was
        // forgotten, and the one before it was written over what was typed:
        // -0.5 was entered as 0.5, and 1e12 as 102.
        open(12);
        await typeNoNumber();
        await typeText(then);
        expect(input().value).toBe(then);
        await typeText(more);
        expect(input().value).toBe(more);
        expect(formex.values.price).toBe(reads);
    });

    it("shows a number that comes back after another took its place", async () => {
        open(12);
        await typeNoNumber();
        await act(async () => { formex.setFieldValue("price", 5); });
        await act(async () => { formex.setFieldValue("price", 12); });
        expect(input().value).toBe("12");
    });

    it("stops the save, says why, and can be corrected", async () => {
        open(12);
        await typeNoNumber();
        expect(formex.dirty).toBe(true);
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([]);
        expect(reason()).toBeTruthy();
        expect(input().getAttribute("aria-invalid")).toBe("true");
        // Put back over it, the stored number would take away what is being typed.
        expect(input().value).toBe("");

        await typeText("1.5");
        expect(reason()).toBeNull();
        await save();
        expect(writes).toEqual([{ title: "New", price: 1.5 }]);
    });

    it("says why as the field is left, and not while a number is half typed", async () => {
        open(12);
        await typeNoNumber();
        expect(reason()).toBeNull();
        await act(async () => { fireEvent.blur(input()); });
        expect(reason()).toBeTruthy();
    });

    it("emptied, is an emptied number", async () => {
        open(12);
        await typeNoNumber();
        await typeText("");
        await save();
        expect(writes).toEqual([{ price: null }]);
    });

    it("is gone after Discard", async () => {
        open(12);
        await typeNoNumber();
        await save();
        await act(async () => { formex.resetForm({ undoable: true }); });
        expect(input().value).toBe("12");
        expect(reason()).toBeNull();
        expect(formex.dirty).toBe(false);
    });
});
