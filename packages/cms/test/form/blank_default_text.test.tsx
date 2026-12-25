/**
 * @jest-environment jsdom
 */
/**
 * A NOT NULL text column whose own default is `''`, as WordPress, Rails and
 * Django make them: blank is a value there. The form called it missing, so a
 * row that holds it could not be saved, and emptying one wrote a refused NULL.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, FormContext, PostgresProperties, StringProperty, AdminRow } from "@corabase/cms-types";

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}
Object.assign(global, { ResizeObserver: ResizeObserverStub });

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, rowActions: [], rowViews: [], resolvedSlots: [] }),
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

import { AuthControllerContext, CustomizationControllerContext, CorabaseI18nProvider } from "@corabase/app";
import { mapPropertyToZod } from "../../src/form/validation";
import { AdminRowForm } from "../../src/form/EntityForm";
import { getTableBindingForProperty } from "../../src/components/CollectionTableBinding/table_bindings";
import { rowOf, saving } from "../helpers/form_rows";
import { fakeAuthController, fakeCustomization, fakeUser } from "../helpers/fakes";

type Post = Record<string, unknown>;

const blank = { validation: { required: true }, defaultValue: "" };
const properties: PostgresProperties = {
    title: { type: "string", name: "Title" },
    subtitle: { type: "string", name: "Subtitle", ...blank, admin: { clearable: true } },
    summary: { type: "string", name: "Summary", ...blank, admin: { multiline: true } }
};

async function editAndSave(stored: Post, label: string, typed: string) {
    const collection: AdminCollection = { slug: "posts", name: "Posts", properties };
    const payloads: Post[] = [];
    let ctx: FormContext<Post> | undefined;
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController({ user: fakeUser("u1") })}>
            <CustomizationControllerContext.Provider
                value={fakeCustomization()}>
                <AdminRowForm<Post>
                    path="posts"
                    id="1"
                    collection={collection}
                    row={rowOf({ id: "1", path: "posts", values: stored } as AdminRow<Post>)}
                    initialStatus="existing"
                    onFormContextReady={(c) => {
                        ctx = c;
                    }}
                    onSubmit={saving(jest.fn(async (v: Post) => {
                        payloads.push(v);
                        return { id: "1", path: "posts", values: { ...stored, ...v } };
                    }))}
                    computedInitialValues={stored}/>
            </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
    await act(async () => {
        fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value: typed } });
    });
    await act(async () => {
        await ctx!.submit();
    });
    return { payloads };
}

describe("a required text whose own default is blank", () => {

    it("does not stop a row that holds it from being saved", async () => {
        const { payloads } = await editAndSave({ title: "T", subtitle: "", summary: "" }, "Title", "New");
        expect(payloads).toEqual([{ title: "New" }]);
    });

    it.each([["Subtitle", "subtitle"], ["Summary", "summary"]])("holds the blank when %s is emptied", async (label, key) => {
        const { payloads } = await editAndSave({ title: "T", subtitle: "Old", summary: "Old" }, label, "");
        expect(payloads).toEqual([{ [key]: "" }]);
    });

    it("holds the blank when its cell is emptied", async () => {
        const property: StringProperty = { type: "string", name: "Subtitle", ...blank };
        const Cell = getTableBindingForProperty(property, true)!.Component;
        const updateValue = jest.fn<(value: unknown) => void>();
        render(<Cell propertyKey="subtitle" property={property} disabled={false} selected={true} size="m" align="left"
            entity={{ id: "1", path: "posts", values: { subtitle: "Old" } }} path="posts"
            internalValue="Old" updateValue={updateValue}/>);
        await act(async () => {
            fireEvent.change(screen.getByDisplayValue("Old"), { target: { value: "" } });
        });
        await waitFor(() => expect(updateValue).toHaveBeenLastCalledWith(""));
    });

    it("is still required of null, and every other required text of a blank", () => {
        const accepts = (property: StringProperty, value: unknown) => mapPropertyToZod({ property, name: "p" }).safeParse(value).success;
        expect(accepts({ type: "string", name: "P", ...blank }, "")).toBe(true);
        expect(accepts({ type: "string", name: "P", ...blank }, null)).toBe(false);
        expect(accepts({ type: "string", name: "P", validation: { required: true } }, "")).toBe(false);
        expect(accepts({ type: "string", name: "P", validation: { required: true }, defaultValue: "x" }, "")).toBe(false);
    });
});
