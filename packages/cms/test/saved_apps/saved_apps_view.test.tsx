/**
 * @jest-environment jsdom
 */
/**
 * The list of saved apps names the tables each one reads, as list_apps
 * answers them (`savedAppSummary` in `@corabase/server`).
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

jest.mock("@corabase/app", () => ({
    ...jest.requireActual<typeof import("@corabase/app")>("@corabase/app"),
    useApiBase: () => "http://localhost/api",
    useApiConfig: () => undefined
}));

import { SavedAppsView } from "../../src/saved_apps/SavedAppsView";
import { InEnglish } from "../helpers/english";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

describe("SavedAppsView", () => {
    it("shows the tables an app reads", async () => {
        const answer = {
            jsonrpc: "2.0",
            id: 1,
            result: {
                structuredContent: {
                    apps: [{ id: "a1", title: "Desk", visibility: "team", roles: [], ownerId: "u1", updatedAt: "2026-12-22T10:00:00.000Z", tables: ["orders", "customers"] }]
                }
            }
        };
        globalThis.fetch = jest.fn<typeof fetch>(async () => ({ ok: true, status: 200, json: async () => answer }) as Response);
        render(<SavedAppsView/>, { wrapper: InEnglish });
        expect(await screen.findByText("Desk")).toBeTruthy();
        expect(screen.getByText("orders, customers")).toBeTruthy();
    });

    it("opens an app again after its frame was closed, by going back to the list", async () => {
        const summary = { id: "a1", title: "Desk", visibility: "team", roles: [], ownerId: "u1", updatedAt: "2026-12-22T10:00:00.000Z", tables: ["orders"] };
        const results: Record<string, unknown> = {
            list_apps: { structuredContent: { apps: [summary] } },
            open_app: { structuredContent: { tables: ["orders"] } },
            "resources/read": { contents: [{ text: "<html><head></head><body></body></html>" }] }
        };
        globalThis.fetch = jest.fn<typeof fetch>(async (_url, init) => {
            const { method, params } = JSON.parse(String(init?.body));
            return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: results[params?.name ?? method] }) } as Response;
        });
        const { container } = render(<SavedAppsView/>, { wrapper: InEnglish });
        fireEvent.click(await screen.findByText("Desk"));
        await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
        const source = container.querySelector("iframe")?.contentWindow ?? null;
        await act(async () => {
            window.dispatchEvent(new MessageEvent("message", { data: { jsonrpc: "2.0", method: "corabase/frame-left" }, source }));
        });
        expect(container.querySelector("iframe")).toBeNull();
        expect(screen.getByRole("alert")).toBeTruthy();

        fireEvent.click(screen.getByLabelText("Back to saved apps"));
        fireEvent.click(await screen.findByText("Desk"));
        await waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
        expect(screen.queryByRole("alert")).toBeNull();
    });
});
