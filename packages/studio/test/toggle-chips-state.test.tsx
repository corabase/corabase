/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * What is picked in a dialog: a webhook's events and table, a storage rule's
 * operations, a schedule, a new column's primary key.
 *
 * Each was a coloured `Chip`, on in one colour and off in grey, so which ones
 * were on was said by the colour and nothing else. The kit's toggle is
 * `FilterChip`, which draws an outline and says `aria-pressed`.
 */
jest.mock("@corabase/app", () => ({
    useApiBase: () => "/api",
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => ({ open: () => undefined }),
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
    useModeController: () => ({ mode: "light" }),
    ConfirmationDialog: () => null,
    UserSelectPopover: () => null,
    useTableDescriptors: () => ({ status: "ready", tables: [{ slug: "tasks" }] })
}));
jest.mock("@corabase/ui", () => {
    const stub = jest.requireActual<Record<string, unknown>>("@corabase/ui");
    const { FilterChip } = jest.requireActual<Record<string, unknown>>("../../ui/src/components/FilterChip");
    const { Chip } = jest.requireActual<Record<string, unknown>>("../../ui/src/components/Chip");
    return new Proxy({}, {
        get: (_target, key: string | symbol) => key === "FilterChip" ? FilterChip : key === "Chip" ? Chip : stub[key as string],
        has: () => true
    });
});

import { StoragePoliciesPanel } from "../src/components/StorageView/StoragePoliciesPanel";
import { DbCronJobsPanel } from "../src/components/CronJobs/DbCronJobsPanel";
import { WebhooksView } from "../src/components/Webhooks/WebhooksView";
import { AuthSimulationSelector } from "../src/components/AuthSimulationSelector";
import { PolicyEditor } from "../src/components/RLSEditor/PolicyEditor";
import { CreateTableDialog } from "../src/components/TableEditor/CreateTableDialog";

const originalFetch = globalThis.fetch;
beforeEach(() => {
    const body = { webhooks: [], policies: [], jobs: [] };
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body })
    });
});
afterEach(() => {
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: originalFetch });
});

const isOn = (name: string) => screen.getAllByRole("button", { name })[0].getAttribute("aria-pressed");
const press = (name: string) => fireEvent.click(screen.getAllByRole("button", { name })[0]);
const openDialog = async (name: string) => fireEvent.click((await screen.findAllByRole("button", { name }))[0]);

describe("a chip that is switched on and off says which it is", () => {
    it("a webhook's events, and the table it listens to", async () => {
        render(<WebhooksView/>);
        await openDialog("studio_webhooks_new");
        expect(isOn("INSERT")).toBe("true");
        press("INSERT");
        expect(isOn("INSERT")).toBe("false");

        expect([isOn("studio_webhooks_all_tables"), isOn("tasks")]).toEqual(["true", "false"]);
        press("tasks");
        expect([isOn("studio_webhooks_all_tables"), isOn("tasks")]).toEqual(["false", "true"]);
        expect(screen.getByRole("group", { name: "studio_events" })).toBeTruthy();
    });

    it("a storage rule's operations", async () => {
        render(<StoragePoliciesPanel/>);
        await openDialog("studio_new_policy");
        const group = screen.getByRole("group", { name: "studio_storage_policies_allowed_operations" });
        const [first] = Array.from(group.querySelectorAll("button"));
        const before = first.getAttribute("aria-pressed");
        fireEvent.click(first);
        expect([before, first.getAttribute("aria-pressed")].sort()).toEqual(["false", "true"]);
    });

    it("a schedule", async () => {
        render(<DbCronJobsPanel/>);
        await openDialog("studio_cron_db_new");
        const presets = Array.from(document.querySelectorAll("button[aria-pressed]"));
        expect(presets.length).toBeGreaterThan(1);
        fireEvent.click(presets[1]);
        expect(presets.map(preset => preset.getAttribute("aria-pressed")).filter(on => on === "true")).toHaveLength(1);
        expect(presets[1].getAttribute("aria-pressed")).toBe("true");
    });

    it("a new column's primary key and NOT NULL, and its inputs have names", () => {
        render(<CreateTableDialog schema="public" open={true} onOpenChange={() => undefined} onCreated={() => undefined}/>);
        expect(isOn("PK")).toBe("true");
        press("PK");
        expect(isOn("PK")).toBe("false");
        press("NN");
        expect(isOn("NN")).toBe("false");
        for (const name of ["studio_tables_column_name", "studio_tables_sql_type", "studio_tables_default_expr"]) {
            expect(screen.getAllByLabelText(name).length).toBeGreaterThan(0);
        }
    });

    it("a policy's command", () => {
        render(<PolicyEditor schema="public" table="posts" onSave={() => undefined} onCancel={() => undefined}/>);
        expect([isOn("ALL"), isOn("SELECT")]).toEqual(["true", "false"]);
        press("SELECT");
        expect([isOn("ALL"), isOn("SELECT")]).toEqual(["false", "true"]);
        expect(screen.getByRole("group", { name: "studio_policy_command" })).toBeTruthy();
    });

    it("who a request runs as", () => {
        const Field = () => {
            const [authMode, setAuthMode] = React.useState<"jwt" | "none">("jwt");
            return <AuthSimulationSelector
                authMode={authMode}
                setAuthMode={setAuthMode}
                selectedUser={null}
                setSelectedUser={() => undefined}
                users={[]}
                currentUser={null}/>;
        };
        render(<Field/>);
        expect([isOn("studio_auth_jwt"), isOn("studio_auth_none")]).toEqual(["true", "false"]);
        press("studio_auth_none");
        expect([isOn("studio_auth_jwt"), isOn("studio_auth_none")]).toEqual(["false", "true"]);
    });
});
