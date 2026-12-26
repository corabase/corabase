/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection } from "@corabase/cms-types";
jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useStorageSource: () => ({})
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { AuthControllerContext, CorabaseI18nProvider, CustomizationControllerContext } from "@corabase/app";
import { SnackbarProvider } from "notistack";
import { AdminRowForm } from "../../src/form/EntityForm";
import { StringNumberFilterField } from "../../src/components/SelectableTable/filters/StringNumberFilterField";
import { ImportFileUpload } from "../../src/data_import/components/ImportFileUpload";
import { rowOf, saving } from "../helpers/form_rows";
import { fakeAuthController, fakeCustomization } from "../helpers/fakes";

/**
 * A form, a filter and an import in a German panel speak German.
 *
 * What a field refuses, how a filter compares and why a file cannot be
 * imported were typed in English where they were raised, and stayed English
 * whatever the panel's language.
 */

type Row = Record<string, unknown>;

const products: AdminCollection = {
    slug: "products",
    name: "Produkte",
    properties: { title: { type: "string", name: "Titel", validation: { required: true } } }
};

const inGerman = async (children: React.ReactNode) => {
    render(<CorabaseI18nProvider locale="de">
        <AuthControllerContext.Provider value={fakeAuthController()}>
            <CustomizationControllerContext.Provider value={fakeCustomization()}>
                <SnackbarProvider>{children}</SnackbarProvider>
            </CustomizationControllerContext.Provider>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>);
    // The language arrives as a chunk of its own.
    await act(async () => { await import("../../../app/src/locales/de"); });
};

// A refused save scrolls to its field; jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = () => undefined; });

describe("in a German panel", () => {
    it("a form says in German what it refuses", async () => {
        await inGerman(<AdminRowForm<Row>
            path="products"
            row={rowOf(undefined)}
            collection={products}
            initialStatus="new"
            onSubmit={saving(async () => ({ id: "1", path: "products", values: {} }))}
            computedInitialValues={{ title: null }}/>);
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Erstellen" })); });
        expect((await screen.findAllByText("Erforderlich")).length).toBeGreaterThan(0);
    });

    it("a filter names its value in German", async () => {
        await inGerman(<StringNumberFilterField name="Titel" type="string" value={["==", "Stuhl"]} setValue={jest.fn()}/>);
        expect(await screen.findByLabelText("Filterwert für Titel")).toBeTruthy();
    });

    it("an import says in German why it cannot read a file", async () => {
        const onDataAdded = jest.fn();
        await inGerman(<ImportFileUpload onDataAdded={onDataAdded}/>);
        const input = document.querySelector("input[type=file]");
        if (!input) throw new Error("no file input");
        const empty = new File([""], "leer.csv", { type: "text/csv" });
        await act(async () => { fireEvent.change(input, { target: { files: [empty] } }); });
        expect(await screen.findByText("Die CSV-Datei ist leer")).toBeTruthy();
        expect(onDataAdded).not.toHaveBeenCalled();
    });
});
