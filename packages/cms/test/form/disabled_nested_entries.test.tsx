/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render, within } from "@testing-library/react";
import type { AdminCollection, AdminRow, PostgresProperty } from "@corabase/cms-types";

/**
 * A field that cannot be edited, all the way down.
 *
 * The list of a disabled block or list field kept its menus (remove,
 * duplicate, move), a block kept its type picker and its value, and the rows
 * of a map inside a key-value field kept everything: each was handed the
 * field's `disabled` and dropped it.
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

const fields: Record<string, { property: PostgresProperty, value: unknown }> = {
    "a block list": {
        property: { type: "array", name: "Field", oneOf: { properties: { heading: { type: "string", name: "Heading" } } } },
        value: [{ type: "heading", value: "Hello" }, { type: "heading", value: "World" }]
    },
    "a list": {
        property: { type: "array", name: "Field", of: { type: "string", name: "Item" } },
        value: ["Hello", "World"]
    },
    "a key-value map": {
        property: { type: "map", name: "Field", keyValue: true },
        value: {
            title: "Hello",
            empty: "",
            inner: { a: "x", b: "" },
            list: ["x", 2, true, { deep: "y" }]
        }
    }
};

function open({ property, value }: { property: PostgresProperty, value: unknown }, { disabledField = false, disabledForm = false }) {
    const collection: AdminCollection = {
        slug: "posts",
        name: "Posts",
        properties: { field: disabledField ? { ...property, admin: { disabled: true } } as PostgresProperty : property }
    };
    const stored: AdminRow<Values> = { id: "1", path: "posts", values: { field: value } };
    const { container } = render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="posts"
            id="1"
            collection={collection}
            row={rowOf(stored)}
            initialStatus="existing"
            disabled={disabledForm}
            showDefaultActions={false}
            onSubmit={saving(async () => stored)}
            computedInitialValues={stored.values}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
    return container;
}

/** What can still be used to edit: not what copies, nor the headers that fold a section. */
function enabledControls(container: HTMLElement): string[] {
    const controls = ["textbox", "spinbutton", "button", "combobox", "switch", "checkbox"]
        .flatMap(role => within(container).queryAllByRole(role));
    return controls
        .filter(control => !control.hasAttribute("disabled") && control.getAttribute("aria-disabled") !== "true")
        .filter(control => !control.hasAttribute("aria-expanded") || control.getAttribute("aria-haspopup") !== null)
        .filter(control => !control.getAttribute("aria-label")?.startsWith("Copy"))
        .map(control => control.outerHTML.slice(0, 200));
}

describe.each(Object.entries(fields))("%s", (_name, field) => {
    it("offers its controls when it can be edited", () => {
        expect(enabledControls(open(field, {})).length).toBeGreaterThan(3);
    });

    it("offers none when the field is disabled", () => {
        expect(enabledControls(open(field, { disabledField: true }))).toEqual([]);
    });

    it("offers none when the form is disabled", () => {
        expect(enabledControls(open(field, { disabledForm: true }))).toEqual([]);
    });
});
