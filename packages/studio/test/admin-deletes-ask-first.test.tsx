/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FakeResponse } from "./helpers/fakeResponse";

/**
 * A scheduled job and a storage policy were deleted by one click on the bin of
 * their row, with nothing to undo it. A storage policy decides who reads files.
 */
const translation = { t: (key: string, values?: Record<string, unknown>) => values?.name ? `${key} ${String(values.name)}` : key, i18n: { language: "en" } };
const snackbar = { open: () => undefined };
jest.mock("@corabase/app", () => ({
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useApiBase: () => "/api",
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => snackbar,
    useTranslation: () => translation,
    ConfirmationDialog: ({ open, title, body, onAccept, onCancel }: { open: boolean, title: React.ReactNode, body: React.ReactNode, onAccept: () => void, onCancel: () => void }) => open
        ? <div role="alertdialog"><h2>{title}</h2>{body}<button onClick={onAccept}>accept it</button><button onClick={onCancel}>keep it</button></div>
        : null
}));

import { DbCronJobsPanel } from "../src/components/CronJobs/DbCronJobsPanel";
import { StoragePoliciesPanel } from "../src/components/StorageView/StoragePoliciesPanel";

const realFetch = global.fetch;
const deleted: string[] = [];
beforeEach(() => {
    deleted.length = 0;
    global.fetch = jest.fn<typeof fetch>(async (input, init) => {
        if (init?.method === "DELETE") deleted.push(String(input));
        return new FakeResponse({ json: {
            jobs: [{ id: "j1", name: "cleanup", schedule: "0 0 * * *", kind: "sql", config: { sql: "DELETE FROM sessions" }, enabled: true }],
            policies: [{ id: "p1", name: "invoices", bucket: "default", pathPattern: "invoices/**", operations: ["read"], rule: { kind: "owner", param: "uid" }, priority: 100, enabled: true }]
        } });
    });
});
afterEach(() => { global.fetch = realFetch; });

describe.each([
    { what: "a scheduled job", panel: <DbCronJobsPanel/>, bin: "studio_cron_db_delete_aria cleanup", names: "cleanup", path: "/api/admin/cron/jobs/j1" },
    { what: "a storage policy", panel: <StoragePoliciesPanel/>, bin: "studio_storage_policies_delete_aria", names: "invoices", path: "/api/admin/storage/policies/p1" }
])("deleting $what", ({ panel, bin, names, path }) => {
    it("asks first, naming it, and deletes only on the answer", async () => {
        render(panel);
        fireEvent.click(await screen.findByRole("button", { name: bin }));
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(deleted).toEqual([]);

        expect(screen.getByRole("alertdialog").textContent).toContain(names);
        fireEvent.click(screen.getByText("keep it"));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(deleted).toEqual([]);

        fireEvent.click(screen.getByRole("button", { name: bin }));
        fireEvent.click(screen.getByText("accept it"));
        await waitFor(() => expect(deleted).toEqual([path]));
        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    });
});
