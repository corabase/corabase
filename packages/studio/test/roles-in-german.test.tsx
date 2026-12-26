/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { de } from "../../app/src/locales/de";

/**
 * The server describes the built-in role, in English: a German page of German
 * words had that one paragraph in English. And its introduction, a line longer
 * than in English, was cut off with no way to read the rest.
 */

const german = new Map<string, unknown>(Object.entries(de));
const t = (key: string) => String(german.get(key) ?? key);

jest.mock("@corabase/app", () => ({
    useApiBase: () => "/api",
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => ({ open: jest.fn() }),
    useTranslation: () => ({ t, i18n: { language: "de" } }),
    ConfirmationDialog: () => null,
    ErrorView: () => null
}));

import { summarizeRoles } from "@corabase/types";
import { RolesView } from "../src/components/Roles/RolesView";

const originalFetch = globalThis.fetch;

afterEach(() => {
    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: originalFetch });
});

it("describes the admin role in the panel's language, and a role of the project in its own words", async () => {
    const support = { id: "support", name: "support", description: "Support desk", scopes: [], source: "database" };
    const body = { roles: [...summarizeRoles(), support] };
    Object.defineProperty(globalThis, "fetch", {
        configurable: true,
        writable: true,
        value: async () => ({ ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body), json: async () => body })
    });
    render(<RolesView/>);
    expect(await screen.findByText("Support desk")).toBeTruthy();
    expect(screen.queryByText(/Holds every scope/)).toBeNull();
    expect(screen.getByText(t("studio_roles_admin_description"))).toBeTruthy();
    expect(german.has("studio_roles_admin_description")).toBe(true);
});

it("offers its introduction whole where it is cut off", async () => {
    render(<RolesView/>);
    const text = t("studio_roles_header_description");
    expect((await screen.findByText(text)).getAttribute("title")).toBe(text);
});
