/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * Text that is no number in a number entry of a key-value map, or of a list in
 * one: `12e`, and in Firefox and Safari any text.
 *
 * The browser hands it over as an empty text, and the entry took it for an
 * emptied box: a Save wrote null over the stored number.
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
    properties: { title: { type: "string", name: "Title" }, attrs: { type: "map", name: "Attrs", keyValue: true } }
};

let formex: FormexController<Values>;
let writes: Values[];

function Live() {
    formex = useFormex<Values>();
    return null;
}

function open(attrs: Values) {
    writes = [];
    const stored: AdminRow<Values> = { id: "1", path: "products", values: { attrs } };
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

const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, text: string, isNumber: boolean) => act(async () => {
    Object.defineProperty(input(label), "validity", { value: { badInput: !isNumber }, configurable: true });
    fireEvent.input(input(label), { target: { value: isNumber ? text : "" } });
});
const save = () => act(async () => { await formex.handleSubmit(); });
/** What the entry itself is described by; the field says it too, once a save was refused. */
const reason = (label: string) => document.getElementById(input(label).getAttribute("aria-describedby") ?? "")?.textContent;

describe("text that is no number in a number entry", () => {
    it.each([
        ["a map", { size: 12 }, "Value: size", { size: 1.5 }],
        ["a list", { sizes: [12, 7] }, "Value 1", { sizes: [1.5, 7] }]
    ])("of %s stops the save, says why, and can be corrected", async (_name, stored, label, corrected) => {
        open(stored);
        await type(label, "12e", false);
        expect(formex.values.attrs).toEqual(stored);
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([]);
        expect(reason(label)).toBe("Must be a number");
        expect(input(label).getAttribute("aria-invalid")).toBe("true");
        expect(input(label).value).toBe("");

        await type(label, "1.5", true);
        expect(screen.queryByText("Must be a number")).toBeNull();
        await save();
        expect(writes).toEqual([{ title: "New", attrs: corrected }]);
    });

    it("emptied after it is the entry emptied", async () => {
        open({ size: 12 });
        await type("Value: size", "12e", false);
        await type("Value: size", "", true);
        await save();
        expect(writes).toEqual([{ attrs: { size: null } }]);
    });
});
