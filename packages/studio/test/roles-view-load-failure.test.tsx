/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { translateEn } from "./en-translation";

/**
 * With the server stopped, Roles said "Failed to fetch" and, under it, that no
 * custom roles were configured yet: an answer nobody had given.
 */

const translation = { t: translateEn, i18n: { language: "en" } };

jest.mock("@corabase/app", () => ({
    useApiBase: () => "http://api.test/api",
    useApiConfig: () => ({ apiUrl: "http://api.test", getAuthToken: async () => "token" }),
    useAuthController: () => ({ getAuthToken: async () => "token" }),
    useSnackbarController: () => ({ open: jest.fn() }),
    useTranslation: () => translation,
    ErrorView: ({ title, error, onRetry }: { title?: string; error: React.ReactNode; onRetry?: () => void }) =>
        <div role="alert">{title} {error}<button type="button" onClick={onRetry}>Retry</button></div>,
    ConfirmationDialog: () => null
}));

import { RolesView } from "../src/components/Roles/RolesView";

const originalFetch = globalThis.fetch;
const answer = jest.fn<() => Promise<Response>>();
beforeEach(() => { answer.mockReset(); globalThis.fetch = answer; });
afterEach(() => { globalThis.fetch = originalFetch; });

const ok = () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }),
    json: async () => ({ roles: [] }), text: async () => "{\"roles\":[]}" }) as Response;

describe("roles that cannot be read", () => {
    it("says so with a way to try again, and does not say there are none", async () => {
        answer.mockRejectedValueOnce(new Error("Failed to fetch"));
        render(<RolesView/>);
        expect((await screen.findByRole("alert")).textContent).toContain("Failed to fetch");
        expect(screen.queryByText(translateEn("studio_users_roles_empty"))).toBeNull();

        answer.mockImplementation(async () => ok());
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(await screen.findByText(translateEn("studio_users_roles_empty"))).toBeTruthy();
    });
});
