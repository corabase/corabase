/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { FakeResponse } from "./helpers/fakeResponse";

/**
 * A schema change asks the server for its SQL before it shows anything. On a
 * slow server "Review SQL" and every drop button did nothing one could see
 * until the answer came, so they were pressed again.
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
    const CircularProgress = () => <div role="progressbar"/>;
    return new Proxy(stub, {
        get: (target, key: string) => key === "Dialog" ? Dialog : key === "CircularProgress" ? CircularProgress : target[key],
        has: () => true
    });
});

import { useDdlConfirm } from "../src/components/TableEditor/DdlConfirm";

function Host() {
    const { confirm, dialog } = useDdlConfirm();
    return (
        <>
            <button onClick={() => void confirm({ title: "Drop column amount", path: "/x", method: "DELETE", body: {}, done: "done" })}>drop</button>
            {dialog}
        </>
    );
}

let answer: (response: FakeResponse) => void;
beforeEach(() => {
    jest.clearAllMocks();
    globalThis.fetch = jest.fn<typeof fetch>(() => new Promise<Response>(resolve => { answer = resolve; }));
});
const run = () => screen.getByText<HTMLButtonElement>("studio_tables_ddl_run");
const statements = new FakeResponse({ json: { statements: ["ALTER TABLE invoices DROP COLUMN amount;"] } });
const settle = (response: FakeResponse) => act(async () => { answer(response); await new Promise(resolve => setTimeout(resolve, 0)); });
const press = () => act(async () => { fireEvent.click(screen.getByText("drop")); await new Promise(resolve => setTimeout(resolve, 0)); });

describe("reviewing a schema change on a slow server", () => {
    it("opens at once, and runs nothing until the SQL is shown", async () => {
        render(<Host/>);
        await press();
        expect(screen.getByText("Drop column amount")).toBeTruthy();
        expect(screen.getByRole("progressbar")).toBeTruthy();
        expect(run().disabled).toBe(true);
        await settle(statements);
        expect(screen.queryByRole("progressbar")).toBeNull();
        expect(run().disabled).toBe(false);
    });

    it("stays closed when it was cancelled before the SQL came", async () => {
        render(<Host/>);
        await press();
        fireEvent.click(screen.getByText("cancel"));
        await settle(statements);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("closes and says why when there is no SQL to show", async () => {
        render(<Host/>);
        await press();
        await settle(new FakeResponse({ status: 403, json: { error: { message: "Needs schema:write" } } }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(snackbar.open).toHaveBeenCalledWith({ type: "error", message: "Needs schema:write" });
    });
});
