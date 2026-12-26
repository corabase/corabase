/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { FakeResponse } from "./helpers/fakeResponse";

/**
 * The rows are read again after an insert, a delete or a refresh, and a cell
 * can be open for editing meanwhile. What was typed was then written to
 * whichever row had come to stand at that place.
 */
const translation = { t: (key: string) => key, i18n: { language: "en" } };
const snackbar = { open: () => undefined };
const corabase = { authController: { user: null } };
jest.mock("@corabase/app", () => ({
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useApiBase: () => "/api",
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useCorabaseContext: () => corabase,
    useCorabaseClient: () => undefined,
    useAdminUserRequest: () => async () => ({}),
    useTableDescriptors: () => ({ status: "ready", tables: [] }),
    useSnackbarController: () => snackbar,
    useTranslation: () => translation,
    UserSelectPopover: () => null,
    ConfirmationDialog: () => null
}));
jest.mock("@corabase/ui", () => {
    const stub = jest.requireActual<Record<string, unknown>>("@corabase/ui");
    type Column = { key: string };
    type Props = { data?: object[], columns: Column[], cellRenderer: (params: object) => React.ReactNode };
    const overrides: Record<string, unknown> = {
        // Rows by their place, as the real one keys them.
        VirtualTable: ({ data = [], columns, cellRenderer }: Props) => (
            <div>
                {data.map((rowData, rowIndex) => <div key={rowIndex}>
                    {columns.map((column, columnIndex) => <div key={column.key}>{cellRenderer({ rowData, rowIndex, column, columnIndex, columns })}</div>)}
                </div>)}
            </div>
        ),
        TextareaAutosize: ({ defaultValue, onBlur, onKeyDown, "aria-label": label }: React.ComponentProps<"textarea">) =>
            <textarea aria-label={label} defaultValue={defaultValue} onBlur={onBlur} onKeyDown={onKeyDown}/>
    };
    return new Proxy(overrides, {
        get: (target, key: string | symbol) => typeof key === "string" && key in target ? target[key] : stub[key as string],
        has: () => true
    });
});

import { DataTab } from "../src/components/TableEditor/tabs/DataTab";
import { parseTablesResponse } from "../src/components/TableEditor/tableModel";

const columns = [
    { name: "id", key: "id", type: "integer", udt: "int4", primaryKey: true, notNull: true },
    { name: "title", key: "title", type: "text", udt: "text" }
];
const [table] = parseTablesResponse({ tables: [{ schema: "public", name: "notes", slug: "notes", served: true, exposed: true, declared: false, meta: null, columns, primaryKey: ["id"] }] });

const realFetch = global.fetch;
let rows: { id: string, title: string }[];
const written: unknown[] = [];
beforeEach(() => {
    written.length = 0;
    rows = [{ id: "1", title: "first" }, { id: "2", title: "second" }];
    global.fetch = jest.fn<typeof fetch>(async (_input, init) => {
        if (init?.method === "PATCH") {
            written.push(JSON.parse(String(init.body)));
            return new FakeResponse({ json: { row: { id: "1", title: "typed" } } });
        }
        return new FakeResponse({ json: { columns, rows, primaryKey: ["id"], count: { value: rows.length, exact: true }, readOnly: false } });
    });
});
afterEach(() => { global.fetch = realFetch; });

describe("editing a cell while the rows are read again", () => {
    it("writes to the row it was opened on", async () => {
        render(<MemoryRouter><DataTab table={table}/></MemoryRouter>);
        fireEvent.doubleClick(await screen.findByText("first"));
        const box = await screen.findByLabelText<HTMLTextAreaElement>("title");
        box.value = "typed";

        // Somebody added a row before it, and the table is read again.
        rows = [{ id: "3", title: "new" }, ...rows];
        fireEvent.click(screen.getByRole("button", { name: "studio_tables_refresh_rows" }));
        await screen.findByText("second");
        await waitFor(() => expect(screen.getAllByText(/^(first|second)$/)).toHaveLength(2));

        fireEvent.keyDown(screen.getByLabelText("title"), { key: "Enter" });
        await waitFor(() => expect(written).toHaveLength(1));
        expect(written[0]).toMatchObject({ key: { id: "1" }, values: { title: "typed" } });
        expect(await screen.findByText("typed")).toBeTruthy();
    });
});

describe("importing a CSV that cannot be read whole", () => {
    it("says which line, and offers nothing to import", async () => {
        render(<MemoryRouter><DataTab table={table}/></MemoryRouter>);
        await screen.findByText("first");
        fireEvent.click(screen.getByRole("button", { name: "studio_tables_import_csv" }));
        const pick = async (text: string) => {
            const file = Object.assign(new File([text], "notes.csv"), { text: async () => text });
            fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });
        };
        await pick("id,title\n3,three\n");
        expect(await screen.findByText("studio_tables_import_summary")).toBeTruthy();

        await pick("id,title\n3,\"three\n4,four\n");
        expect(await screen.findByText("import_csv_unclosed_quote")).toBeTruthy();
        expect(screen.queryByText("studio_tables_import_summary")).toBeNull();
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "studio_tables_import_rows" }).disabled).toBe(true);
    });
});
