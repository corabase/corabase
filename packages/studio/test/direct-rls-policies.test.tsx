/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEnTranslation } from "./en-translation";

/**
 * "Direct Policies (DB)" opened on the first table of the database whatever
 * the tab beside it had selected, and its bin dropped a live policy on the
 * click.
 */

const snackbar = { open: jest.fn() };
jest.mock("@corabase/app", () => ({
    useApiBase: () => "/api",
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => snackbar,
    useTranslation: () => useEnTranslation(),
    ConfirmationDialog: ({ open, title, body, onAccept, onCancel }: {
        open: boolean; title: React.ReactNode; body: React.ReactNode; onAccept: () => void; onCancel: () => void;
    }) => open ? <div role="alertdialog"><h2>{title}</h2><p>{body}</p><button onClick={onCancel}>Keep</button><button onClick={onAccept}>Go on</button></div> : null
}));

import { DirectRlsPoliciesPanel } from "../src/components/RLSEditor/DirectRlsPoliciesPanel";

const table = (schema: string, name: string, policy: string) => ({
    schema, name, rlsEnabled: true, policies: [{ name: policy, operation: "SELECT", roles: ["PUBLIC"], using: "true", withCheck: null }]
});
const originalFetch = globalThis.fetch;
let deleted: string[] = [];

beforeEach(() => {
    deleted = [];
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: async (input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.method === "DELETE") deleted.push(String(input));
            const body = { tables: [table("public", "invoices", "invoices_read"), table("public", "notes", "notes_read")] };
            return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body), json: async () => body };
        }
    });
});
afterEach(() => {
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: originalFetch });
});

describe("the policies of the database itself", () => {
    it("opens on the table that was selected, and says which one is picked here", async () => {
        const onTableChange = jest.fn();
        render(<DirectRlsPoliciesPanel initialTable="public.notes" onTableChange={onTableChange}/>);
        expect(await screen.findByText("notes_read")).toBeTruthy();
        expect(screen.queryByText("invoices_read")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: /invoices/ }));
        expect(await screen.findByText("invoices_read")).toBeTruthy();
        expect(onTableChange).toHaveBeenCalledWith("public.invoices");
    });

    it("opens on the first table when none was", async () => {
        render(<DirectRlsPoliciesPanel/>);
        expect(await screen.findByText("invoices_read")).toBeTruthy();
    });

    it("asks before it drops a policy, and says from where", async () => {
        render(<DirectRlsPoliciesPanel/>);
        fireEvent.click(await screen.findByRole("button", { name: "Drop policy invoices_read" }));
        expect(deleted).toEqual([]);
        expect(screen.getByRole("alertdialog").textContent).toContain("invoices_read is removed from invoices in the database");

        fireEvent.click(screen.getByRole("button", { name: "Keep" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(deleted).toEqual([]);

        fireEvent.click(screen.getByRole("button", { name: "Drop policy invoices_read" }));
        fireEvent.click(screen.getByRole("button", { name: "Go on" }));
        await waitFor(() => expect(deleted).toEqual(["/api/admin/db/tables/invoices/policies/invoices_read"]));
    });
});
