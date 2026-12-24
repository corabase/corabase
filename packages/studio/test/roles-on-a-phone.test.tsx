/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { useEnTranslation } from "./en-translation";

/**
 * At 390 px the roles table kept its four columns and the scopes, which say
 * what a role may do, were cut off at the edge of the screen.
 */

jest.mock("@corabase/app", () => ({
    useApiBase: () => "/api",
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => ({ open: jest.fn() }),
    useTranslation: () => useEnTranslation(),
    ConfirmationDialog: () => null,
    ErrorView: () => null
}));

import { RolesView } from "../src/components/Roles/RolesView";

const originalFetch = globalThis.fetch;

/** Lays every element out at this width: jsdom lays out nothing. */
function setViewWidth(width: number) {
    jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
        width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({})
    }));
}

async function cellsOfSupport(): Promise<HTMLElement[]> {
    const body = { roles: [{ id: "support", name: "support", description: "Support desk", scopes: ["users:read", "logs:read"], source: "database" }] };
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: async () => ({ ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body), json: async () => body })
    });
    render(<RolesView/>);
    const row = (await screen.findByText("support")).closest("tr");
    if (!row) throw new Error("no row");
    return [...row.querySelectorAll("td")];
}

afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: originalFetch });
});

describe("the roles on a phone", () => {
    it("puts what a role may do under its name", async () => {
        setViewWidth(390);
        const cells = await cellsOfSupport();
        expect(cells).toHaveLength(2);
        for (const text of ["Support desk", "users:read", "logs:read"]) expect(cells[0].textContent).toContain(text);
    });

    it("keeps its columns where there is room", async () => {
        setViewWidth(1024);
        expect(await cellsOfSupport()).toHaveLength(4);
    });
});
