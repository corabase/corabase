/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * The field that is being typed in keeps the focus when a new record is saved.
 *
 * The page of a new record becomes the page of the record it stored: another
 * form, with the same fields. The field that had the focus went with the old
 * one, and what was typed next went nowhere.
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
import { AdminRowForm } from "../../src/form/EntityForm";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";
import { rowOf, saving } from "../helpers/form_rows";

type Values = Record<string, unknown>;

const collection: AdminCollection = {
    slug: "products",
    name: "Products",
    properties: {
        title: { type: "string", name: "Title" },
        summary: { type: "string", name: "Summary" },
        price: { type: "number", name: "Price" }
    }
};

let open: (page: string) => void;
let finish: () => void;

/** A page per record, each with a form of its own, as the panel's routes have. */
function Pages() {
    const [page, setPage] = useState("new");
    const [stored, setStored] = useState<AdminRow<Values>>();
    open = setPage;
    const opened = page === "new" ? undefined : page === stored?.id ? stored : { id: page, path: "products", values: { title: "Other", summary: "Other" } };
    return <div role="dialog" tabIndex={-1}>
        {page === "loading" && <p>Loading</p>}
        <input aria-label="Elsewhere"/>
        {page !== "loading" && <AdminRowForm<Values>
            key={page}
            path="products"
            id={opened?.id}
            collection={collection}
            row={opened && rowOf(opened)}
            initialStatus={opened ? "existing" : "new"}
            onSubmit={saving((values: Values) => new Promise<AdminRow<Values>>(resolve => {
                finish = () => {
                    const row = { id: "7", path: "products", values };
                    setStored(row);
                    resolve(row);
                };
            }))}
            // The record is read before its own form is drawn.
            onSaved={() => setPage("loading")}
            computedInitialValues={opened?.values ?? {}}/>}
    </div>;
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

/** `inPanel`: a panel or a dialog, which takes the focus that is lost inside it. */
async function createWithFocusIn(name: string, inPanel = false) {
    const loseFocus = () => {
        // jsdom leaves the focus on a disabled field, and has no way to blur one. A browser takes it.
        field("Elsewhere").focus();
        field("Elsewhere").blur();
        if (inPanel) screen.getByRole("dialog").focus();
    };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
            <CustomizationControllerContext.Provider value={fakeCustomization()}>
                <Pages/>
            </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
    act(() => field(name).focus());
    await act(async () => { fireEvent.change(field(name), { target: { value: name === "Price" ? "12" : "A long lamp" } }); });
    if (name !== "Price") field(name).setSelectionRange(2, 6);
    await act(async () => { fireEvent.keyDown(field(name), { key: "s", metaKey: true }); });
    await waitFor(() => expect(field(name).disabled).toBe(true));
    loseFocus();
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByText("Loading")).not.toBeNull());
    if (inPanel) screen.getByRole("dialog").focus();
    expect(document.activeElement).toBe(inPanel ? screen.getByRole("dialog") : document.body);
}

afterEach(cleanup);

describe("the focus over the save of a new record", () => {
    it("is in the same field of the record's own form, with its selection", async () => {
        await createWithFocusIn("Summary");
        await act(async () => open("7"));
        expect(document.activeElement).toBe(field("Summary"));
        expect([field("Summary").selectionStart, field("Summary").selectionEnd]).toEqual([2, 6]);
    });

    it("is in a number field too, which has no selection to read", async () => {
        await createWithFocusIn("Price");
        await act(async () => open("7"));
        expect(document.activeElement).toBe(field("Price"));
    });

    it("is there in a panel, which has the focus by then", async () => {
        await createWithFocusIn("Summary", true);
        await act(async () => open("7"));
        expect(document.activeElement).toBe(field("Summary"));
    });

    it("is not moved in another record", async () => {
        await createWithFocusIn("Summary");
        await act(async () => open("8"));
        expect(document.activeElement).toBe(document.body);
    });

    it("is not taken from where the user went meanwhile", async () => {
        await createWithFocusIn("Summary");
        fireEvent.pointerDown(document.body);
        await act(async () => open("7"));
        expect(document.activeElement).toBe(document.body);
    });
});
