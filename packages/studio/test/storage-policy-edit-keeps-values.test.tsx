/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEnTranslation } from "./en-translation";

/**
 * Editing a storage policy keeps what was not touched.
 *
 * A priority of 0, the server's own default, was read as none and saved as
 * 100, and so was a text that is no number: the order policies are tried in
 * changed with a rename. A claim compared with a segment of the path was saved
 * as one compared with an empty text, which nobody has.
 */

const snackbar = { open: jest.fn() };
const policies: Record<string, unknown>[] = [];
const patched: Record<string, unknown>[] = [];
const requestJson = async (_path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (init?.method === "PATCH" && init.body) patched.push(init.body);
    return { policies };
};
jest.mock("@corabase/app", () => ({
    useSnackbarController: () => snackbar,
    useTranslation: () => useEnTranslation(),
    ConfirmationDialog: () => null
}));

jest.mock("../src/utils/adminFetch", () => ({
    ...jest.requireActual<typeof import("../src/utils/adminFetch")>("../src/utils/adminFetch"),
    useAdminFetch: () => ({ requestJson })
}));

import { StoragePoliciesPanel } from "../src/components/StorageView/StoragePoliciesPanel";

beforeEach(() => {
    policies.length = 0;
    patched.length = 0;
});

/** The kit is stubbed here: a field's label is an attribute of its input. */
function field(label: string): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>(`input[label="${label}"]`);
    if (!input) throw new Error(`no field ${label}`);
    return input;
}
async function edit(policy: Record<string, unknown>) {
    policies.push({ id: "p1", name: "Files", bucket: "default", pathPattern: "orgs/:org/**", operations: ["read"], enabled: true, ...policy });
    render(<StoragePoliciesPanel/>);
    await waitFor(() => expect(screen.getByText("Files")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /edit/i })); });
    fireEvent.change(field("Policy Name"), { target: { value: "Renamed" } });
}
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: /save/i });
const priority = () => field("Priority (higher runs first)");

it("keeps a priority of 0", async () => {
    await edit({ priority: 0, rule: { kind: "public" } });
    await act(async () => { fireEvent.click(save()); });
    expect(patched).toEqual([expect.objectContaining({ name: "Renamed", priority: 0 })]);
});

it("does not save a priority that is no whole number", async () => {
    await edit({ priority: 5, rule: { kind: "public" } });
    for (const text of ["1o", "1.5"]) {
        fireEvent.change(priority(), { target: { value: text } });
        expect(save().disabled).toBe(true);
        expect(screen.getByRole("alert").textContent).toBe("Priority must be an integer");
    }
    fireEvent.change(priority(), { target: { value: " -3 " } });
    await act(async () => { fireEvent.click(save()); });
    expect(patched).toEqual([expect.objectContaining({ priority: -3 })]);
});

it("keeps the path segment a claim is compared with", async () => {
    await edit({ priority: 5, rule: { kind: "claim", claim: "org_id", param: "org" } });
    await act(async () => { fireEvent.click(save()); });
    expect(patched).toEqual([expect.objectContaining({ rule: { kind: "claim", claim: "org_id", param: "org" } })]);
});

/** Every shape the server stores; see `validateDeclarativeStorageRule`. */
it.each([
    { kind: "public" },
    { kind: "authenticated" },
    { kind: "roles", roles: ["editor", "support"] },
    { kind: "roles", roles: ["Sales, EMEA"] },
    { kind: "owner", param: "org" },
    { kind: "claim", claim: "org_id", equals: "acme" },
    { kind: "claim", claim: "org_id", equals: " acme " },
    { kind: "claim", claim: "org_id", equals: "" },
    { kind: "claim", claim: "org_id", param: "org" },
    // The segment decides. Without it, whoever has the value reads every org's files.
    { kind: "claim", claim: "org_id", param: "org", equals: "acme" }
])("keeps the rule %j over a rename", async (rule) => {
    await edit({ priority: 5, rule });
    await act(async () => { fireEvent.click(save()); });
    expect(patched).toEqual([expect.objectContaining({ name: "Renamed", rule })]);
});

it("keeps the path segment when only the claim is renamed, and drops it for a value typed instead", async () => {
    await edit({ priority: 5, rule: { kind: "claim", claim: "org_id", param: "org", equals: "acme" } });
    fireEvent.change(field("Claim key"), { target: { value: "tenant" } });
    await act(async () => { fireEvent.click(save()); });
    expect(patched.at(-1)?.rule).toEqual({ kind: "claim", claim: "tenant", param: "org", equals: "acme" });
    // Saved, the dialog closed. Opened again, on a value of its own:
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /edit/i })); });
    fireEvent.change(field("Expected value"), { target: { value: "globex" } });
    await act(async () => { fireEvent.click(save()); });
    expect(patched.at(-1)?.rule).toEqual({ kind: "claim", claim: "org_id", equals: "globex" });
});
