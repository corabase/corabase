/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";

/**
 * A table declared in code runs on its declaration. The Settings tab offered
 * its switches all the same: turning "Expose" off said "saved" and the table
 * stayed on the API. It shows what the declaration says, and where to change it.
 */
jest.mock("@corabase/app", () => ({
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useApiBase: () => "/api",
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => ({ open: () => undefined }),
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
    ConfirmationDialog: () => null
}));
jest.mock("@corabase/ui", () => {
    const stub = jest.requireActual<Record<string, unknown>>("@corabase/ui");
    const overrides: Record<string, unknown> = {
        TextField: ({ label, value, disabled }: { label: string, value: string, disabled?: boolean }) =>
            <input aria-label={label} value={value} disabled={disabled} readOnly/>,
        BooleanSwitchWithLabel: ({ label, value, disabled }: { label: string, value: boolean, disabled?: boolean }) =>
            <input type="checkbox" aria-label={label} checked={value} disabled={disabled} readOnly/>
    };
    return new Proxy(overrides, {
        get: (target, key: string | symbol) => typeof key === "string" && key in target ? target[key] : stub[key as string],
        has: () => true
    });
});

import { SettingsTab } from "../src/components/TableEditor/tabs/SettingsTab";
import { notServedReasonKey, parseTablesResponse } from "../src/components/TableEditor/tableModel";

function show(declared: boolean) {
    const [table] = parseTablesResponse({ tables: [{
        schema: "public", name: "notes", slug: "notes", served: true, exposed: true, declared,
        meta: { slug: "notes", exposed: true, description: "Notes", historyEnabled: true, readonlyColumns: [], softDeleteColumn: null }
    }] });
    render(<SettingsTab table={table} onChanged={() => undefined} onTableReplaced={() => undefined}/>);
}
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

describe("the Settings tab", () => {
    it("shows a declared table's settings, and does not offer to save them", () => {
        show(true);
        expect(box("studio_tables_history_label").checked).toBe(true);
        for (const setting of ["expose", "read_only", "soft_delete", "history"]) {
            expect(box(`studio_tables_${setting}_label`).disabled).toBe(true);
        }
        expect(screen.getByText("studio_tables_settings_declared")).toBeTruthy();
        expect(screen.queryByText("studio_tables_save_settings")).toBeNull();
    });

    it("says a table the code leaves out is not served, and does not offer to save its settings", () => {
        const [, scratch] = parseTablesResponse({ tables: [
            { schema: "public", name: "notes", served: true, exposed: true, declared: true },
            { schema: "public", name: "scratch", served: false, exposed: false, declared: false, rlsEnabled: false, meta: null }
        ] });
        expect(notServedReasonKey(scratch)).toBe("studio_tables_not_served_not_declared");
        render(<SettingsTab table={scratch} onChanged={() => undefined} onTableReplaced={() => undefined}/>);
        expect(box("studio_tables_expose_label").disabled).toBe(true);
        expect(box("studio_tables_expose_label").checked).toBe(false);
        expect(screen.getByText("studio_tables_settings_undeclared")).toBeTruthy();
        expect(screen.queryByText("studio_tables_save_settings")).toBeNull();
    });

    it("edits a table that comes from the database", () => {
        show(false);
        expect(box("studio_tables_history_label").disabled).toBe(false);
        expect(screen.queryByText("studio_tables_settings_declared")).toBeNull();
        expect(screen.getByText("studio_tables_save_settings")).toBeTruthy();
    });
});
