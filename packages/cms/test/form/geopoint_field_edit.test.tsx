/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * Text in a geopoint that is no location.
 *
 * It stays in the inputs, because no value can hold it. The form did not know:
 * a Save went ahead without it and said it had saved, and Discard left it on
 * screen. It counts as an edit now, stops the Save with its reason, and goes
 * with Discard, as a refused key of a map or number of a vector does.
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
    slug: "places",
    name: "Places",
    properties: { title: { type: "string", name: "Title" }, spot: { type: "geopoint", name: "Spot" } }
};

let formex: FormexController<Values>;
let writes: Values[];

function Live() {
    formex = useFormex<Values>();
    return null;
}

function open(spot: unknown, opened: AdminCollection = collection) {
    writes = [];
    const stored: AdminRow<Values> = { id: "1", path: "places", values: { spot } };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="places"
            id="1"
            collection={opened}
            row={rowOf(stored)}
            initialStatus="existing"
            afterFields={<Live/>}
            onSubmit={saving(async (values: Values) => {
                writes.push(values);
                return { id: "1", path: "places", values: { ...stored.values, ...values } };
            })}
            computedInitialValues={stored.values}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
}

const input = (name: "Latitude" | "Longitude") => screen.getByLabelText<HTMLInputElement>(name);
const change = (name: "Latitude" | "Longitude", value: string) =>
    act(async () => { fireEvent.change(input(name), { target: { value } }); });
const texts = () => [input("Latitude").value, input("Longitude").value];
const save = () => act(async () => { await formex.handleSubmit(); });
const discard = () => act(async () => { formex.resetForm({ undoable: true }); });
const barcelona = { latitude: 41.38, longitude: 2.17 };

describe("text that is no location", () => {
    it.each([
        ["Latitude", "north", /Latitude must be between/],
        ["Latitude", "95", /Latitude must be between/],
        ["Longitude", "-", /Longitude must be between/],
        ["Longitude", "", /needs both/]
    ] as const)("%s %j stops the save, says why, and can be corrected", async (name, text, reason) => {
        open(barcelona);
        await change(name, text);
        expect(formex.dirty).toBe(true);
        expect(formex.values.spot).toEqual(barcelona);
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([]);
        expect(Object.keys(formex.errors)).toEqual(["spot"]);
        expect(screen.getByText(reason)).toBeTruthy();

        await change(name, "1.5");
        expect(screen.queryByText(reason)).toBeNull();
        await save();
        expect(writes).toEqual([{ title: "New", spot: { ...barcelona, [name.toLowerCase()]: 1.5 } }]);
    });

    it.each([false, true])("is gone after Discard (after a refused save: %j)", async (refused) => {
        open(barcelona);
        await change("Latitude", "north");
        if (refused) await save();
        await discard();
        expect(texts()).toEqual(["41.38", "2.17"]);
        expect(screen.queryByText(/must be between/)).toBeNull();
        expect(formex.dirty).toBe(false);

        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
    });

    it("goes with an edit that did reach the value", async () => {
        open(barcelona);
        await change("Latitude", "10");
        await change("Longitude", "east");
        await discard();
        expect(texts()).toEqual(["41.38", "2.17"]);
        expect(formex.dirty).toBe(false);
    });

    it("is no edit once taken back", async () => {
        open(null);
        await change("Latitude", "4");
        expect(formex.dirty).toBe(true);
        await change("Latitude", "");
        expect(formex.dirty).toBe(false);
    });

    it("half typed, does not hold up another field's autosave", async () => {
        jest.useFakeTimers();
        try {
            open(null, { ...collection, formAutoSave: true });
            await act(async () => { formex.setFieldValue("title", "New"); });
            await change("Latitude", "41");
            await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
            expect(writes).toEqual([{ title: "New" }]);
            expect(texts()).toEqual(["41", ""]);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("a location typed one character at a time", () => {
    it("keeps the sign of a coordinate between -1 and 0", async () => {
        open(barcelona);
        for (const text of ["-", "-0", "-0.", "-0.5"]) {
            await change("Longitude", text);
            expect(texts()).toEqual(["41.38", text]);
        }
        expect(formex.values.spot).toEqual({ ...barcelona, longitude: -0.5 });
    });
});

describe("a stored location that is out of range", () => {
    it("does not stop the save of another field", async () => {
        open({ latitude: 95, longitude: 2 });
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
    });
});
