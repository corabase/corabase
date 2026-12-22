/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * Naming an entry of a key-value map.
 *
 * Every keystroke in the key was the entry's name at once. Typing `en-US` in a
 * map that already had `en` made the new row the stored `en` halfway: its key
 * input locked, and deleting the row deleted the stored entry. With `en` empty
 * it was renamed instead. The key is the row's own until it is left, Enter is
 * pressed or the form is saved, and one another entry has is refused.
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
import { FormField } from "../../src/form/FormField";
import type { AdminRowFormProps } from "../../src/types/components/EntityFormProps";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";
import { rowOf, saving } from "../helpers/form_rows";

type Values = Record<string, unknown>;

const collection: AdminCollection = {
    slug: "posts",
    name: "Posts",
    properties: { title: { type: "string", name: "Title" }, attrs: { type: "map", name: "Attrs", keyValue: true } }
};

let formex: FormexController<Values>;
let writes: Values[];

/** The form as it is now; the context it hands its container follows only some changes. */
function Live() {
    formex = useFormex<Values>();
    return null;
}


function open(attrs: unknown, opened: AdminCollection = collection, props: Partial<AdminRowFormProps<Values>> = {}) {
    writes = [];
    const stored: AdminRow<Values> = { id: "1", path: "posts", values: { attrs } };
    render(<CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="posts"
            id="1"
            collection={opened}
            row={rowOf(stored)}
            initialStatus="existing"
            afterFields={<Live/>}
            onSubmit={saving(async (values: Values) => {
                writes.push(values);
                return { id: "1", path: "posts", values: { ...stored.values, ...values } };
            })}
            computedInitialValues={stored.values}
            {...props}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
}

const keys = () => screen.getAllByPlaceholderText("key") as HTMLInputElement[];
const lastKey = () => keys()[keys().length - 1];
const change = (element: HTMLElement, value: string) => act(async () => { fireEvent.change(element, { target: { value } }); });
const leave = (element: HTMLElement) => act(async () => { fireEvent.blur(element); });
const press = (name: string | RegExp, last = false) => act(async () => {
    const buttons = screen.getAllByRole("button", { name });
    fireEvent.click(buttons[last ? buttons.length - 1 : 0]);
});
/** One character at a time, as it is typed. */
async function typeKey(text: string) {
    for (let end = 1; end <= text.length; end++) {
        expect(lastKey().disabled).toBe(false);
        await change(lastKey(), text.slice(0, end));
    }
}
const save = () => act(async () => { await formex.handleSubmit(); });
const attrs = () => formex.values.attrs;

describe("naming a new entry", () => {
    it.each([
        ["Hello"],
        [""]
    ])("whose key starts with a stored one (%j) leaves the stored entry alone", async (en) => {
        open({ en, fr: "Bonjour" });
        await press(/add/i);
        await typeKey("en-US");
        expect(attrs()).toEqual({ en, fr: "Bonjour" });
        await leave(lastKey());
        expect(attrs()).toEqual({ en, fr: "Bonjour", "en-US": "" });

        await press("delete", true);
        expect(attrs()).toEqual({ en, fr: "Bonjour" });
        expect(keys().map(key => key.value)).toEqual(["en", "fr"]);
    });

    it("names it on Enter, without sending the form", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("de");
        let sent = true;
        await act(async () => { sent = fireEvent.keyDown(lastKey(), { key: "Enter" }); });
        // `false`: the browser's own Enter, which submits the form, is off.
        expect(sent).toBe(false);
        expect(attrs()).toEqual({ en: "Hello", de: "" });
        expect(writes).toEqual([]);
    });

    it("lets its value be typed once it has a key to go under", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        const value = () => screen.getAllByPlaceholderText("value").at(-1) as HTMLInputElement;
        expect(value().disabled).toBe(true);
        await typeKey("en");
        // `en` is taken: there is nowhere for a value to go.
        expect(value().disabled).toBe(true);
        await typeKey("en-US");
        expect(value().disabled).toBe(false);
        await leave(lastKey());
        await change(value(), "Hi");
        expect(attrs()).toEqual({ en: "Hello", "en-US": "Hi" });
    });

    it("refuses a key another entry has, and says so", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("en");
        expect(screen.queryByText(/already an entry/)).toBeNull();
        await leave(lastKey());
        expect(screen.getByText("There is already an entry with the key \"en\"")).toBeTruthy();
        expect(attrs()).toEqual({ en: "Hello" });
        expect(keys().map(key => key.value)).toEqual(["en", "en"]);

        // Deleting the refused row takes nothing else with it.
        await press("delete", true);
        expect(attrs()).toEqual({ en: "Hello" });
        expect(keys().map(key => key.value)).toEqual(["en"]);
    });
});

describe("a key every object answers to", () => {
    it.each(["constructor", "toString"])("%s is a key like another", async (key) => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey(key);
        await leave(lastKey());
        expect(screen.queryByText(/already an entry/)).toBeNull();
        expect(attrs()).toEqual({ en: "Hello", [key]: "" });

        // Removed again, it leaves nothing to save.
        await press("delete", true);
        expect(Object.keys(attrs() as Values)).toEqual(["en"]);
        expect(formex.dirty).toBe(false);
    });
});

describe("a key still being typed when the form is saved", () => {
    it("is saved", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("de");
        await save();
        expect(writes).toEqual([{ attrs: { en: "Hello", de: "" } }]);
    });

    it("counts as an edit, so the form can be saved and warns before it is left", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("de");
        expect(formex.dirty).toBe(true);
        // Taken back, it is none.
        await change(lastKey(), "");
        await leave(lastKey());
        expect(formex.dirty).toBe(false);
    });

    it("is saved by the keyboard's Save", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("de");
        await act(async () => { fireEvent.keyDown(lastKey(), { key: "s", ctrlKey: true }); });
        expect(writes).toEqual([{ attrs: { en: "Hello", de: "" } }]);
    });

    it("stops the save when another entry has it, and stays to be corrected", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("en");
        await save();
        expect(writes).toEqual([]);
        expect(screen.getAllByText("There is already an entry with the key \"en\"").length).toBeGreaterThan(0);
        expect(lastKey().value).toBe("en");

        await change(lastKey(), "en-US");
        await save();
        expect(writes).toEqual([{ attrs: { en: "Hello", "en-US": "" } }]);
    });
});

describe("two keys held back at once", () => {
    it("are both saved", async () => {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("en");
        await leave(lastKey());
        // Refused, and freed by deleting the entry that had it.
        await press("delete");
        expect(keys().map(key => key.value)).toEqual(["en"]);
        await press(/add/i);
        await typeKey("de");
        await save();
        expect(writes).toHaveLength(1);
        expect(formex.values.attrs).toEqual({ en: "", de: "" });
    });
});

describe("a refused key", () => {
    async function refuse() {
        open({ en: "Hello" });
        await press(/add/i);
        await typeKey("en");
        await save();
        expect(writes).toEqual([]);
    }

    it("is gone after Discard, and does not stop the next save", async () => {
        await refuse();
        await act(async () => { formex.resetForm({ undoable: true }); });
        expect(keys().map(key => key.value)).toEqual(["en"]);
        expect(screen.queryByText(/already an entry/)).toBeNull();
        expect(formex.dirty).toBe(false);

        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
    });

    it("does not stop the next save once its row is removed", async () => {
        await refuse();
        await press("delete", true);
        expect(formex.dirty).toBe(false);
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
    });

    it("keeps the form edited when another field goes back to what it was", async () => {
        await refuse();
        await act(async () => { formex.setFieldValue("title", "New"); });
        await act(async () => { formex.setFieldValue("title", undefined); });
        expect(formex.dirty).toBe(true);
    });
});

describe("a renamed entry whose key was refused", () => {
    it("has its stored key again after Discard", async () => {
        open({ en: "", fr: "Bonjour" });
        await change(keys()[0], "fr");
        await leave(keys()[0]);
        await act(async () => { formex.resetForm({ undoable: true }); });
        expect(keys().map(key => key.value)).toEqual(["en", "fr"]);
        expect(screen.queryByText(/already an entry/)).toBeNull();
    });
});

describe("a refused key in a list of maps", () => {
    const listed: AdminCollection = {
        ...collection,
        properties: {
            title: { type: "string", name: "Title" },
            attrs: { type: "array", name: "Attrs", of: { type: "map", name: "Attr", keyValue: true } }
        }
    };

    it("stops no save once its item has moved", async () => {
        open([{ en: "Hello" }, { fr: "Bonjour" }], listed);
        const removeItem = async (index: number) => {
            await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /Click for options/ })[index]); });
            await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /remove/i })); });
        };
        await press("Add to Attr", true);
        await typeKey("fr");
        await save();
        expect(writes).toEqual([]);
        expect(Object.keys(formex.errors)).toEqual(["attrs.1"]);

        // An item that moves is a new field in its new place, which holds
        // nothing back; what stopped the save is on screen, or gone.
        await removeItem(0);
        expect(keys().map(key => key.value)).toEqual(["fr"]);
        await save();
        expect(writes).toEqual([{ attrs: [{ fr: "Bonjour" }] }]);
    });
});

describe("a refused key whose field is taken off the form", () => {
    it("does not stop the next save", async () => {
        let show: (shown: boolean) => void = () => undefined;
        function Tab() {
            const [shown, setShown] = useState(true);
            show = setShown;
            return shown ? <FormField name="attrs"/> : null;
        }
        open({ en: "Hello" }, collection, { layout: <><FormField name="title"/><Tab/></> });
        await press(/add/i);
        await typeKey("en");
        await save();
        expect(writes).toEqual([]);

        await act(async () => { show(false); });
        await act(async () => { formex.setFieldValue("title", "New"); });
        await save();
        expect(writes).toEqual([{ title: "New" }]);
    });
});

describe("in a form that saves itself", () => {
    it("a key half typed does not hold up another field's save", async () => {
        jest.useFakeTimers();
        try {
            open({ en: "Hello" }, { ...collection, formAutoSave: true });
            await act(async () => { formex.setFieldValue("title", "New"); });
            await press(/add/i);
            await typeKey("en");
            await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
            expect(writes).toEqual([{ title: "New" }]);
            expect(lastKey().value).toBe("en");
        } finally {
            jest.useRealTimers();
        }
    });

    it("a refused key is warned about before the form is left, also after another field's autosave", async () => {
        jest.useFakeTimers();
        try {
            let modified = false;
            open({ en: "Hello" }, { ...collection, formAutoSave: true }, { onValuesModified: (value) => { modified = value; } });
            await press(/add/i);
            await typeKey("en");
            expect(modified).toBe(true);
            await act(async () => { formex.setFieldValue("title", "New"); });
            await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
            expect(writes).toEqual([{ title: "New" }]);
            expect(modified).toBe(true);

            await change(lastKey(), "");
            await leave(lastKey());
            expect(modified).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe("renaming an empty entry", () => {
    it("moves it once, not once per character", async () => {
        open({ en: "", fr: "Bonjour" });
        await change(keys()[0], "enx");
        await change(keys()[0], "english");
        expect(attrs()).toEqual({ en: "", fr: "Bonjour" });
        await leave(keys()[0]);
        expect(attrs()).toEqual({ english: "", fr: "Bonjour" });
    });

    it("keeps its key when it is left empty", async () => {
        open({ en: "", fr: "Bonjour" });
        await change(keys()[0], "");
        await leave(keys()[0]);
        expect(attrs()).toEqual({ en: "", fr: "Bonjour" });
        expect(keys()[0].value).toBe("en");
    });

    it("does not take the key of another entry", async () => {
        open({ en: "", fr: "Bonjour" });
        await change(keys()[0], "fr");
        await leave(keys()[0]);
        expect(attrs()).toEqual({ en: "", fr: "Bonjour" });
        expect(screen.getByText("There is already an entry with the key \"fr\"")).toBeTruthy();
    });
});
