/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * An import that does not run to its end.
 *
 * Cancel closed the dialog and the batches after it were still sent, one after
 * another, with nothing on the screen; a refusal among them was never shown.
 * After a refusal the only ways on were the same rows again, and leaving.
 */

const toasts: { type?: string; title?: string; message: React.ReactNode }[] = [];
const batches: { rows: Record<string, unknown>[]; land: () => void; refuse: (message: string, code?: string, details?: object) => void }[] = [];
const downloads: { rows: object[]; name: string }[] = [];

const mockAccessor = {
    find: async () => ({ data: [], meta: { total: 0, limit: 0, offset: 0, hasMore: false } }),
    createMany: (rows: Record<string, unknown>[]) => new Promise<void>((resolve, reject) => {
        batches.push({ rows, land: () => resolve(), refuse: (message, code, details) => reject(Object.assign(new Error(message), { code, details })) });
    })
};

jest.mock("@corabase/app", () => {
    const customization = { plugins: [], propertyConfigs: {}, rowActions: [], rowViews: [], resolvedSlots: [] };
    const overrides: Record<string, unknown> = {
        useCustomizationController: () => customization,
        useSnackbarController: () => ({ open: (toast: (typeof toasts)[number]) => toasts.push(toast), close: () => undefined }),
        useAuthController: () => ({ user: { uid: "u1" } }),
        useData: () => ({ table: () => mockAccessor }),
        useTranslation: () => jest.requireActual<typeof import("../helpers/english")>("../helpers/english").english
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
jest.mock("../../src/data_export/export/export", () => ({
    downloadDataAsCsv: (rows: object[], name: string) => downloads.push({ rows, name })
}));
jest.mock("../../src/hooks", () => ({ useCollectionRegistryController: () => ({ getCollection: () => undefined }) }));
jest.mock("../../src/components/CollectionTableBinding/CollectionTableBinding", () => ({ CollectionTableBinding: () => null }));
let file: object[] = [];
jest.mock("../../src/data_import/components/ImportFileUpload", () => ({
    ImportFileUpload: ({ onDataAdded }: { onDataAdded: (data: object[]) => void }) =>
        <button onClick={() => onDataAdded(file)}>load file</button>
}));

import { ImportCollectionAction } from "../../src/data_import/import/ImportCollectionAction";
import { fakeCorabaseContext, fakeRowSelectionController, fakeRowTableController } from "../helpers/fakes";

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* no layout in jsdom */ }
        unobserve() { /* no layout in jsdom */ }
        disconnect() { /* no layout in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

beforeEach(() => {
    toasts.length = batches.length = downloads.length = 0;
    // Two batches of 500 and a rest.
    file = Array.from({ length: 1100 }, (_, i) => ({ title: `t${i}`, kind: i === 0 ? "" : "x" }));
});
afterEach(cleanup);

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
/** Cancel, and the moment the dialog takes to go. */
const cancel = async () => {
    await press("Cancel");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
};
const press = async (name: string | RegExp) => {
    fireEvent.click(screen.getByRole("button", { name }));
    await settle();
};

function show() {
    render(<ImportCollectionAction
        collection={{ slug: "items", name: "Items", properties: { title: { type: "string", name: "Title" }, kind: { type: "string", name: "Kind" } } }}
        path={"items"}
        relativePath={"items"}
        parentCollectionSlugs={[]}
        parentRowIds={[]}
        selectionController={fakeRowSelectionController()}
        tableController={fakeRowTableController()}
        openNewDocument={() => undefined}
        context={fakeCorabaseContext()}/>);
}

async function loadFile() {
    await press("Import");
    await press("load file");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
}

async function startImport() {
    show();
    await loadFile();
    await press("Next");
    await press("Save data");
    expect(batches).toHaveLength(1);
}

describe("an import that stops", () => {

    it("sends no batch after Cancel, and says how many rows were imported", async () => {
        await startImport();
        await cancel();
        await act(async () => { batches[0].land(); });
        await settle();
        expect(batches).toHaveLength(1);
        expect(toasts.map(toast => toast.message)).toEqual(["500 of 1100 rows were imported."]);
    });

    it("names the field another record has the value of, and the row", async () => {
        await startImport();
        await act(async () => {
            batches[0].refuse("Row 7: Cannot complete operation: a unique constraint (items_title_key) was violated in \"items\".",
                "PG_23505", { violations: [{ field: "title", code: "23505" }] });
        });
        await settle();
        screen.getByText("Title must be unique: another record already has this value");
        screen.getByText(/Row 8 is the one that failed/);
        expect(screen.queryByText(/items_title_key/)).toBeNull();
    });

    it("says that the batch under way at Cancel was refused", async () => {
        await startImport();
        await cancel();
        await act(async () => { batches[0].refuse("no such kind"); });
        await settle();
        expect(toasts).toHaveLength(1);
        expect(toasts[0].type).toBe("error");
        expect(String(toasts[0].message)).toContain("no such kind");
        expect(String(toasts[0].message)).toContain("0 of 1100 rows were imported.");
    });

    // The batch may be stored: only its answer is missing. Said to be "not
    // written", it was sent again, and its rows were there twice.
    it("says that rows without an answer may have been written", async () => {
        await startImport();
        await act(async () => { batches[0].land(); });
        await settle();
        await act(async () => { batches[1].refuse("Could not reach the server", "NETWORK_ERROR"); });
        await settle();
        const said = document.body.textContent;
        expect(said).toContain("No answer came for rows 501–1000: they may have been written.");
        expect(said).not.toContain("not written");
    });

    it("says so after Cancel too", async () => {
        await startImport();
        await cancel();
        await act(async () => { batches[0].refuse("The outcome is not known", "WRITE_OUTCOME_UNKNOWN"); });
        await settle();
        expect(String(toasts[0].message)).toContain("No answer came for rows 1–500: they may have been written.");
    });

    it("still says that refused rows were not written", async () => {
        await startImport();
        await act(async () => { batches[0].refuse("Row 3: no such kind", "WRITE_DENIED"); });
        await settle();
        expect(document.body.textContent).toContain("The import stopped on rows 1–500, which were not written.");
    });

    it("gives back the rows that were not imported, as the file had them", async () => {
        await startImport();
        await act(async () => { batches[0].land(); });
        await settle();
        await act(async () => { batches[1].refuse("Row 3: no such kind"); });
        await settle();
        await press("Download the rows not imported");
        expect(downloads).toHaveLength(1);
        expect(downloads[0].rows).toEqual(file.slice(500));
    });

    it("keeps the default values of one import out of the next", async () => {
        show();
        await loadFile();
        await press("Default values");
        fireEvent.change(screen.getByRole("textbox", { name: "Default value: Kind" }), { target: { value: "y" } });
        await cancel();
        await loadFile();
        await press("Next");
        await press("Save data");
        expect(batches[0].rows[0]).toEqual({ title: "t0" });
    });

    it("fills a new row with the default value", async () => {
        show();
        await loadFile();
        await press("Default values");
        fireEvent.change(screen.getByRole("textbox", { name: "Default value: Kind" }), { target: { value: "y" } });
        await press("Next");
        await press("Save data");
        expect(batches[0].rows.slice(0, 2)).toEqual([{ title: "t0", kind: "y" }, { title: "t1", kind: "x" }]);
    });

    it("an emptied default value is none", async () => {
        show();
        await loadFile();
        await press("Default values");
        const field = screen.getByRole("textbox", { name: "Default value: Kind" });
        fireEvent.change(field, { target: { value: "y" } });
        fireEvent.change(field, { target: { value: "" } });
        await press("Next");
        await press("Save data");
        expect(batches[0].rows[0]).toEqual({ title: "t0" });
    });
});
