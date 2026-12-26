/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FakeResponse } from "./helpers/fakeResponse";

/**
 * Adding a column is two steps: the form, then the SQL it makes. The form was
 * closed before the SQL was even asked for, so a change Postgres refused (a
 * NOT NULL column on a table with rows), or a look at the SQL and a "Cancel",
 * threw away everything typed.
 */
const snackbar = { open: jest.fn() };
const authController = { getAuthToken: async () => "test-token" };
jest.mock("@corabase/app", () => ({
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: authController.getAuthToken }),
    useApiBase: () => "/api",
    useAuthController: () => authController,
    useSnackbarController: () => snackbar,
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}));
jest.mock("@corabase/ui", () => {
    const stub = jest.requireActual<Record<string, unknown>>("@corabase/ui");
    const Dialog = ({ open, children }: { open?: boolean, children: React.ReactNode }) =>
        open ? <div role="dialog">{children}</div> : null;
    return new Proxy(stub, {
        get: (target, key: string) => key === "Dialog" ? Dialog : target[key],
        has: () => true
    });
});

import { StructureTab } from "../src/components/TableEditor/tabs/StructureTab";
import { parseTablesResponse } from "../src/components/TableEditor/tableModel";

const refusal = "PostgreSQL refused the change: column \"priority\" contains null values.";
const [table] = parseTablesResponse({ tables: [{ schema: "public", name: "invoices", slug: "invoices", served: true, exposed: true, declared: true, meta: null }] });

let answer: (dryRun: boolean) => FakeResponse;
beforeEach(() => {
    jest.clearAllMocks();
    globalThis.fetch = jest.fn<typeof fetch>(async (_url, init) => answer(String(init?.body).includes("\"dryRun\":true")));
});

const preview = new FakeResponse({ json: { statements: ["ALTER TABLE invoices ADD COLUMN priority text NOT NULL;"] } });
const nameField = () => screen.queryByPlaceholderText<HTMLInputElement>("status");

async function runShownSql() {
    const run = await screen.findByText<HTMLButtonElement>("studio_tables_ddl_run");
    await waitFor(() => expect(run.disabled).toBe(false));
    fireEvent.click(run);
}

async function review() {
    const onChanged = jest.fn();
    render(<StructureTab table={table} tables={[table]} details={null} onChanged={onChanged}/>);
    fireEvent.click(screen.getByText("studio_tables_add_column"));
    fireEvent.change(screen.getByPlaceholderText("status"), { target: { value: "priority" } });
    fireEvent.click(screen.getByText("studio_tables_review_sql"));
    return onChanged;
}

describe("the add column form", () => {
    it("keeps what was typed when Postgres refuses the change", async () => {
        answer = (dryRun) => dryRun ? preview : new FakeResponse({ status: 400, json: { error: { message: refusal } } });
        const onChanged = await review();
        await runShownSql();
        await waitFor(() => expect(snackbar.open).toHaveBeenCalledWith({ type: "error", message: refusal }));
        expect(nameField()?.value).toBe("priority");
        expect(onChanged).not.toHaveBeenCalled();
    });

    it("keeps what was typed when the SQL cannot be previewed", async () => {
        answer = () => new FakeResponse({ status: 500, json: { error: { message: "Internal Server Error" } } });
        await review();
        await waitFor(() => expect(snackbar.open).toHaveBeenCalledWith({ type: "error", message: "Internal Server Error" }));
        expect(nameField()?.value).toBe("priority");
    });

    it("closes once the change ran", async () => {
        answer = (dryRun) => dryRun ? preview : new FakeResponse({ json: {} });
        const onChanged = await review();
        await runShownSql();
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(nameField()).toBeNull();
    });
});
