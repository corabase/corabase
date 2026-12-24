/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react";

/**
 * Dropping a table asks for its name. The name typed in a dialog that was then
 * cancelled was still there the next time it opened, with the button armed.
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
        TextField: ({ label, value, onChange }: { label: string, value: string, onChange: React.ChangeEventHandler<HTMLInputElement> }) =>
            <input aria-label={label} value={value} onChange={onChange}/>,
        Dialog: ({ open, children }: { open: boolean, children: React.ReactNode }) => open ? <div role="alertdialog">{children}</div> : null
    };
    return new Proxy(overrides, {
        get: (target, key: string | symbol) => typeof key === "string" && key in target ? target[key] : stub[key as string],
        has: () => true
    });
});

import { SettingsTab } from "../src/components/TableEditor/tabs/SettingsTab";
import { parseTablesResponse } from "../src/components/TableEditor/tableModel";

describe("dropping a table", () => {
    it("asks for the name again after a cancel", () => {
        const [table] = parseTablesResponse({ tables: [{ schema: "public", name: "notes", served: true, exposed: true, declared: false, meta: null }] });
        render(<SettingsTab table={table} onChanged={() => undefined} onTableReplaced={() => undefined}/>);
        const open = () => fireEvent.click(screen.getByRole("button", { name: "studio_tables_drop_table" }));
        const dialog = () => within(screen.getByRole("alertdialog"));
        const drop = () => dialog().getByRole<HTMLButtonElement>("button", { name: "studio_tables_drop_table" });

        open();
        fireEvent.change(dialog().getByLabelText("studio_tables_drop_confirm_label"), { target: { value: "notes" } });
        expect(drop().disabled).toBe(false);
        fireEvent.click(dialog().getByRole("button", { name: "cancel" }));

        open();
        expect(drop().disabled).toBe(true);
    });
});
