/**
 * @jest-environment jsdom
 */
/**
 * The list of saved apps names the tables each one reads, as list_apps
 * answers them (`savedAppSummary` in `@corabase/server`).
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";

jest.mock("@corabase/app", () => ({
    ...jest.requireActual<typeof import("@corabase/app")>("@corabase/app"),
    useApiBase: () => "http://localhost/api",
    useApiConfig: () => undefined
}));

import { SavedAppsView } from "../../src/saved_apps/SavedAppsView";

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
        render(<SavedAppsView/>);
        expect(await screen.findByText("Desk")).toBeTruthy();
        expect(screen.getByText("orders, customers")).toBeTruthy();
    });
});
