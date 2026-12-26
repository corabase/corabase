/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import { Vector } from "@corabase/cms-types";

/**
 * Editing a vector's numbers as text.
 *
 * Every keystroke was parsed into the form, so the `-` of `-0.5` was a NaN in
 * the record, and Cancel closed the editor over whatever had been typed.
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
    slug: "posts",
    name: "Posts",
    properties: { embedding: { type: "vector", name: "Embedding", dimensions: 2 } }
};

let formex: FormexController<Values>;
let writes: Values[];

/** The form as it is now. */
function Live() {
    formex = useFormex<Values>();
    return null;
}

function open(embedding: Vector | null, opened: AdminCollection = collection, onValuesModified?: (modified: boolean) => void) {
    writes = [];
    const stored: AdminRow<Values> = { id: "1", path: "posts", values: { embedding } };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="posts"
            id="1"
            collection={opened}
            onValuesModified={onValuesModified}
            row={rowOf(stored)}
            initialStatus="existing"
            afterFields={<Live/>}
            onSubmit={saving(async (values: Values) => {
                writes.push(values);
                return { id: "1", path: "posts", values: { ...stored.values, ...values } };
            })}
            computedInitialValues={stored.values}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
}

const input = () => screen.getByLabelText("Embedding vector values") as HTMLInputElement;
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const change = (value: string) => act(async () => { fireEvent.change(input(), { target: { value } }); });
/** One character at a time, as it is typed; each one stays as typed. */
async function type(text: string) {
    for (let end = 1; end <= text.length; end++) {
        await change(text.slice(0, end));
        expect(input().value).toBe(text.slice(0, end));
        expect(numbers().some(Number.isNaN)).toBe(false);
    }
}
const numbers = (): number[] => {
    const value = formex.values.embedding;
    return value instanceof Vector ? value.value : [];
};
const save = () => act(async () => { await formex.handleSubmit(); });

describe("a vector edited as text", () => {
    it("takes negative numbers and exponents as they are typed", async () => {
        open(null);
        await press("Add values");
        await type("-0.5, 1e-3");
        await press("Done");
        expect(numbers()).toEqual([-0.5, 0.001]);
    });

    it("goes back to what it was on Cancel", async () => {
        const stored = new Vector([0.1, 0.2]);
        open(stored);
        await press("Edit values");
        await change("0.1, 0.9");
        expect(formex.dirty).toBe(true);
        await press("Cancel");
        expect(numbers()).toEqual([0.1, 0.2]);
        expect(formex.dirty).toBe(false);

        await press("Edit values");
        expect(input().value).toBe("0.1, 0.2");
    });

    it("goes back to no vector on Cancel, when there was none", async () => {
        open(null);
        await press("Add values");
        await change("1, 2");
        await press("Cancel");
        expect(formex.values.embedding).toBeNull();
        expect(formex.dirty).toBe(false);
    });

    it("does not close on what is not a number, and says which", async () => {
        open(new Vector([0.1, 0.2]));
        await press("Edit values");
        await change("0.1, abc");
        expect(screen.queryByText(/is not a number/)).toBeNull();
        await press("Done");
        expect(screen.getAllByText("\"abc\" is not a number").length).toBeGreaterThan(0);
        expect(input().value).toBe("0.1, abc");
        expect(numbers()).toEqual([0.1, 0.2]);

        await press("Cancel");
        expect(formex.dirty).toBe(false);
    });

    it("is not saved without the part that is not a number", async () => {
        open(new Vector([0.1, 0.2]));
        await press("Edit values");
        await change("0.3, 0.4");
        await change("0.3, 0.4x");
        await save();
        expect(writes).toEqual([]);
        expect(screen.getAllByText("\"0.4x\" is not a number").length).toBeGreaterThan(0);

        await change("0.3, 0.45");
        await save();
        expect(writes).toEqual([{ embedding: new Vector([0.3, 0.45]) }]);
    });

    it("follows an undo made while it is open", async () => {
        open(new Vector([0.1, 0.2]));
        await press("Edit values");
        await change("0.3, 0.4");
        await act(async () => { formex.undo(); });
        expect(input().value).toBe("0.1, 0.2");
    });

    it("lets go of text that is not a number on Discard", async () => {
        const stored = new Vector([1, 2]);
        open(stored);
        await press("Edit values");
        await change("1, -");
        await save();
        expect(writes).toEqual([]);
        await act(async () => { formex.resetForm({ undoable: true }); });
        expect(formex.dirty).toBe(false);
        expect(screen.queryAllByText(/is not a number/)).toEqual([]);

        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
        await press("Edit values");
        expect(input().value).toBe("1, 2");
    });

    it("goes back to what was saved on Cancel, once it was saved while open", async () => {
        open(new Vector([1, 2]));
        await press("Edit values");
        await change("3, 4");
        await save();
        expect(writes).toEqual([{ embedding: new Vector([3, 4]) }]);
        await press("Cancel");
        expect(numbers()).toEqual([3, 4]);
        expect(formex.dirty).toBe(false);
    });
});

describe("in a form that saves itself", () => {
    const autoSaved = { ...collection, formAutoSave: true };
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });
    const wait = () => act(async () => { await jest.advanceTimersByTimeAsync(5000); });

    it("text that is not a number yet is warned about before the form is left", async () => {
        let modified = false;
        open(new Vector([1, 2]), autoSaved, (value) => { modified = value; });
        await press("Edit values");
        await change("1, -");
        expect(modified).toBe(true);
        await act(async () => { formex.setFieldValue("title", "New"); });
        await wait();
        // The other field is saved, and the text stays, and stays warned about.
        expect(writes).toEqual([{ title: "New" }]);
        expect(input().value).toBe("1, -");
        expect(modified).toBe(true);

        await press("Cancel");
        expect(modified).toBe(false);
    });

    it("goes back to what it was before the edit on Cancel, though the edit was saved", async () => {
        open(new Vector([1, 2]), autoSaved);
        await press("Edit values");
        await change("3, 4");
        await wait();
        expect(writes).toEqual([{ embedding: new Vector([3, 4]) }]);
        await press("Cancel");
        // Undone, and saved like every other edit.
        expect(numbers()).toEqual([1, 2]);
        expect(formex.dirty).toBe(true);
    });
});
