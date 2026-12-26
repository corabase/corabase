/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow, FormexController } from "@corabase/cms-types";

/**
 * A stored block that names no type.
 *
 * Opening the record gave it the first type and that type's empty value: the
 * form opened with unsaved changes, and the block's own value was gone from
 * the next save.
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
import { useFormex } from "@corabase/forms";
import { AdminRowForm } from "../../src/form/EntityForm";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";
import { rowOf, saving } from "../helpers/form_rows";

type Values = Record<string, unknown>;

let formex: FormexController<Values>;

/** The form as it is now. */
function Live() {
    formex = useFormex<Values>();
    return null;
}

const collection: AdminCollection = {
    slug: "pages",
    name: "Pages",
    properties: {
        title: { type: "string", name: "Title" },
        blocks: { type: "array", name: "Blocks", oneOf: { properties: { heading: { type: "string", name: "Heading" } } } }
    }
};

describe("a stored block with no type", () => {
    it.each([
        ["a value alone", { value: "Hello" }],
        ["nothing", {}]
    ])("holding %s is left as it is stored", async (_name, block) => {
        const writes: Values[] = [];
        const values = { title: "Page", blocks: [block, { type: "heading", value: "World" }] };
        const stored: AdminRow<Values> = { id: "1", path: "pages", values };
        render(<CorabaseI18nProvider locale="en">
            <AuthControllerContext.Provider value={fakeAuthController()}>
            <CustomizationControllerContext.Provider value={fakeCustomization()}>
            <AdminRowForm<Values>
                path="pages"
                id="1"
                collection={collection}
                row={rowOf(stored)}
                initialStatus="existing"
                afterFields={<Live/>}
                onSubmit={saving(async (written: Values) => {
                    writes.push(written);
                    return { id: "1", path: "pages", values: { ...values, ...written } };
                })}
                computedInitialValues={stored.values}/>
            </CustomizationControllerContext.Provider>
            </AuthControllerContext.Provider>
        </CorabaseI18nProvider>);

        expect(formex.dirty).toBe(false);
        expect(formex.values.blocks).toEqual(values.blocks);

        await act(async () => { formex.setFieldValue("title", "New"); });
        await act(async () => { await formex.handleSubmit(); });
        expect(writes).toEqual([{ title: "New" }]);
        // Its type is asked for.
        expect(screen.getAllByRole("combobox", { name: "Type" })).toHaveLength(2);
    });
});
