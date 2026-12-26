/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

/**
 * What is typed while a save is under way.
 *
 * The fields were disabled until the server answered: every letter typed
 * after ⌘S went nowhere, for as long as the save took. It is an edit made
 * after the save: it stays in the form, unsaved, and the next save sends it.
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

import { AuthControllerContext, CorabaseI18nProvider, CustomizationControllerContext, getRowFromMemoryCache } from "@corabase/app";
import { useFormex, type FormexController } from "@corabase/forms";
import { AdminRowForm } from "../../src/form/EntityForm";
import { useFormPendingEdits } from "../../src/form/form_pending_edits";
import type { AdminRowFormProps, OnSavedParams } from "../../src/types/components/EntityFormProps";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";
import { rowOf, saving } from "../helpers/form_rows";

type Values = Record<string, unknown>;

const collection: AdminCollection = {
    slug: "products",
    name: "Products",
    properties: {
        title: { type: "string", name: "Title" },
        price: { type: "number", name: "Price" },
        stamp: { type: "string", name: "Stamp" },
        code: { type: "string", name: "Code", validation: { max: 6 } }
    }
};
const stored: AdminRow<Values> = { id: "1", path: "products", values: { title: "Lamp", price: 12, stamp: "first", code: "a" } };

let formex: FormexController<Values>;
/** What was sent, and how to answer each. */
let writes: { values: Values, answer: (serverSets?: Values) => void, refuse: () => void }[];
let modified: boolean[];
let saved: OnSavedParams[];

function Live() {
    formex = useFormex<Values>();
    return null;
}

let current: Values;
function open(row: AdminRow<Values> | undefined, props: Partial<AdminRowFormProps<Values>> = {}) {
    current = row?.values ?? {};
    return render(form(row, props));
}

function form(row: AdminRow<Values> | undefined, props: Partial<AdminRowFormProps<Values>> = {}) {
    return <CorabaseI18nProvider locale="en">
        <AuthControllerContext.Provider value={fakeAuthController()}>
        <CustomizationControllerContext.Provider value={fakeCustomization()}>
        <AdminRowForm<Values>
            path="products"
            id={row?.id}
            collection={collection}
            row={row && rowOf(row)}
            initialStatus={row ? "existing" : "new"}
            afterFields={<Live/>}
            onValuesModified={(isModified) => { modified.push(isModified); }}
            onSaved={(params) => { saved.push(params); }}
            onSubmit={saving((values: Values) => new Promise<AdminRow<Values>>((resolve, reject) => {
                writes.push({
                    values,
                    answer: (serverSets = {}) => {
                        current = { ...current, ...values, ...serverSets };
                        resolve({ id: "1", path: "products", values: current });
                    },
                    refuse: () => reject(new Error("The server said no"))
                });
            }))}
            {...props}/>
        </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>;
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
async function type(name: string, value: string) {
    // As a browser: a disabled field takes no letter.
    if (field(name).disabled) return;
    await act(async () => { fireEvent.change(field(name), { target: { value } }); });
}
const pressSave = (name = "Title") => act(async () => { fireEvent.keyDown(field(name), { key: "s", metaKey: true }); });
const settle = (answer: () => void) => act(async () => { answer(); });

beforeEach(() => {
    writes = [];
    modified = [];
    saved = [];
    current = stored.values ?? {};
    jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
});

describe("what is typed while a save is under way", () => {
    it.each([["an existing", stored], ["a new", undefined]] as const)("stays in the form of %s record, is unsaved, and is what the next save sends", async (_, row) => {
        open(row);
        await type("Title", "Lamp 2");
        await pressSave();
        await type("Title", "Lamp 2 in red");
        await settle(() => writes[0].answer());

        expect(field("Title").value).toBe("Lamp 2 in red");
        expect(formex.dirty).toBe(true);
        expect(formex.isSubmitting).toBe(false);
        expect(modified.at(-1)).toBe(true);
        expect(saved).toHaveLength(1);
        expect(saved[0].unsavedChanges).toBe(true);

        await pressSave();
        expect(writes).toHaveLength(2);
        expect(writes[1].values).toEqual({ title: "Lamp 2 in red" });
        await settle(() => writes[1].answer());
        expect(formex.dirty).toBe(false);
        expect(modified.at(-1)).toBe(false);
        expect(saved[1].status).toBe("existing");
        expect(saved[1].unsavedChanges).toBeFalsy();
    });

    it("does not keep out what the server set in the other fields", async () => {
        open(stored);
        await type("Title", "lamp");
        await pressSave();
        await type("Price", "13");
        await settle(() => writes[0].answer({ title: "LAMP", stamp: "second" }));

        expect(field("Title").value).toBe("LAMP");
        expect(field("Stamp").value).toBe("second");
        expect(field("Price").value).toBe("13");

        await pressSave();
        expect(writes[1].values).toEqual({ price: 13 });
    });

    it("does not put back what was saved, when the live record comes with the answer and a text editor is still to report", async () => {
        let deliver: (row: AdminRow<Values>) => void = () => undefined;
        /** As the rich text editor: writes what it holds when it is asked. */
        let held: string | undefined;
        function Editor() {
            const pendingEdits = useFormPendingEdits();
            const { setFieldValue } = useFormex<Values>();
            React.useEffect(() => pendingEdits?.onFlush(() => {
                if (held !== undefined) setFieldValue("stamp", held);
                held = undefined;
            }), [pendingEdits, setFieldValue]);
            return null;
        }
        function Page() {
            const [row, setRow] = React.useState<AdminRow<Values>>({ ...stored, etag: "1" });
            deliver = setRow;
            return form(row, { afterFields: <><Live/><Editor/></> });
        }
        render(<Page/>);
        await type("Title", "Lamp 2");
        await pressSave();
        held = "typed";
        const now: AdminRow<Values> = { id: "1", path: "products", etag: "2", values: { ...stored.values, title: "Lamp 2" } };
        await settle(() => {
            writes[0].answer();
            // In the microtask before the form hears of the answer.
            deliver(now);
        });
        expect(formex.values).toMatchObject({ title: "Lamp 2", stamp: "typed" });

        await pressSave();
        expect(writes[1].values).toEqual({ stamp: "typed" });
    });

    it("stays over a change of the same field by the server", async () => {
        open(stored);
        await type("Title", " Lamp 2");
        await pressSave();
        await type("Title", " Lamp 2 in red");
        await settle(() => writes[0].answer({ title: "Lamp 2" }));
        expect(field("Title").value).toBe(" Lamp 2 in red");
        expect(formex.dirty).toBe(true);
    });

    it("is an edit too when it puts back what was stored before the save", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await type("Title", "Lamp");
        await settle(() => writes[0].answer());
        expect(field("Title").value).toBe("Lamp");
        expect(formex.dirty).toBe(true);
    });

    it("stays when the save is refused, with what was sent", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await type("Price", "13");
        await pressSave();
        await type("Title", "Lamp 2 in red");
        await settle(() => writes[0].refuse());
        expect(field("Title").value).toBe("Lamp 2 in red");
        expect(field("Price").value).toBe("13");
        expect(formex.dirty).toBe(true);
        expect(formex.isSubmitting).toBe(false);

        await pressSave();
        expect(writes[1].values).toEqual({ title: "Lamp 2 in red", price: 13 });
    });

    it("is undone to what was saved", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await type("Title", "Lamp 2 in red");
        await settle(() => writes[0].answer());
        await act(async () => { formex.undo(); });
        expect(field("Title").value).toBe("Lamp 2");
        expect(formex.dirty).toBe(false);
    });

    it("is not sent unchecked by the save that was still checking", async () => {
        let checked: (unique: boolean) => void = () => undefined;
        const unique: AdminCollection = {
            ...collection,
            properties: { ...collection.properties, title: { type: "string", name: "Title", validation: { unique: true } } }
        };
        open(stored, { collection: unique, uniqueFieldValidator: () => new Promise<boolean>(resolve => { checked = resolve; }) });
        await type("Title", "Lamp 2");
        await pressSave();
        expect(writes).toHaveLength(0);
        await type("Code", "far too long");
        await settle(() => checked(true));
        expect(writes[0].values).toEqual({ title: "Lamp 2" });
        await settle(() => writes[0].answer());
        expect(field("Code").value).toBe("far too long");
        expect(formex.dirty).toBe(true);
    });

    it("goes along to the form of the created record's own page, with what was typed while that was drawn", async () => {
        const { rerender } = open(undefined);
        await type("Title", "Lamp 2");
        await pressSave();
        await type("Title", "Lamp 2 in");
        await settle(() => writes[0].answer({ stamp: "set" }));
        const handedOver = getRowFromMemoryCache("products/1");
        expect(handedOver).toEqual({ title: "Lamp 2 in" });
        // The page of the record is on its way, with the edit as it was then.
        await type("Title", "Lamp 2 in red");
        const now: AdminRow<Values> = { id: "1", path: "products", values: { title: "Lamp 2", stamp: "set" } };
        rerender(<React.Fragment key="page">{form(now, { initialDirtyValues: handedOver })}</React.Fragment>);
        await act(async () => undefined);

        expect(field("Title").value).toBe("Lamp 2 in red");
        expect(field("Stamp").value).toBe("set");
        expect(formex.dirty).toBe(true);
        await pressSave();
        expect(writes[1].values).toEqual({ title: "Lamp 2 in red" });
    });

    it("does not open the browser's own save dialog when Save is pressed once more", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await settle(() => writes[0].answer());
        // `false`: its default was prevented.
        expect(fireEvent.keyDown(field("Title"), { key: "s", metaKey: true })).toBe(false);
        expect(writes).toHaveLength(1);
    });

    it("leaves nothing behind when nothing was typed", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await settle(() => writes[0].answer({ stamp: "second" }));
        expect(field("Stamp").value).toBe("second");
        expect(formex.dirty).toBe(false);
        expect(modified.at(-1)).toBe(false);
        expect(saved[0].unsavedChanges).toBeFalsy();
    });
});

describe("a second save while the first is under way", () => {
    it("waits for the first, and creates one record", async () => {
        open(undefined);
        await type("Title", "Lamp");
        await pressSave();
        await type("Title", "Lamp in red");
        await pressSave();
        await type("Title", "Lamp in red, tall");
        await pressSave();
        expect(writes).toHaveLength(1);

        await settle(() => writes[0].answer());
        expect(writes).toHaveLength(2);
        expect(writes[1].values).toEqual({ title: "Lamp in red, tall" });
        await settle(() => writes[1].answer());
        expect(writes).toHaveLength(2);
        expect(field("Title").value).toBe("Lamp in red, tall");
        expect(formex.dirty).toBe(false);
        expect(formex.isSubmitting).toBe(false);
        expect(saved.map(({ status }) => status)).toEqual(["new", "existing"]);
    });

    it("writes nothing when nothing was typed since", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await pressSave();
        await settle(() => writes[0].answer());
        expect(writes).toHaveLength(1);
        expect(saved).toHaveLength(1);
        expect(formex.isSubmitting).toBe(false);
        expect(formex.dirty).toBe(false);
    });

    it("does not send the same again after a refusal", async () => {
        open(stored);
        await type("Title", "Lamp 2");
        await pressSave();
        await pressSave();
        await settle(() => writes[0].refuse());
        expect(writes).toHaveLength(1);
        expect(formex.isSubmitting).toBe(false);
        expect(formex.dirty).toBe(true);
    });
});
