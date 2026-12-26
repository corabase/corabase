/**
 * @jest-environment jsdom
 */
/**
 * The app bar's user menu, log out included, opens from the keyboard. Its
 * trigger was a `div` with a button's role and no tab stop, named in English.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

const mockAuth: { user: { uid: string; displayName: string } | null } = { user: null };

jest.mock("@corabase/app", () => ({
    useSlot: () => [],
    useCorabaseContext: () => ({}),
    useAuthController: () => ({ ...mockAuth, signOut: async () => undefined }),
    useLargeLayout: () => true,
    useModeController: () => ({ mode: "light", setMode: () => undefined }),
    useAdminModeController: () => ({ mode: "cms" }),
    useTranslation: () => ({ t: (k: string) => k }),
    CorabaseLogo: () => <svg/>,
    LanguageToggle: () => <span/>,
    RlsSimulatorBar: () => <span/>,
    McpConnectButton: () => null,
    UserSettingsView: () => <span/>
}));
jest.mock("../../src/hooks/navigation/contexts/UrlContext", () => ({
    useUrlController: () => ({ basePath: "/" })
}));
jest.mock("../../src/components/app/useApp", () => ({
    useApp: () => ({ hasDrawer: true, drawerOpen: false, logo: undefined })
}));
jest.mock("../../src/hooks/useBreadcrumbsController", () => ({
    useBreadcrumbsController: () => ({ breadcrumbs: [] })
}));

import { MemoryRouter } from "react-router";
import { DefaultAppBar } from "../../src/components/DefaultAppBar";

const renderBar = () => render(<MemoryRouter><DefaultAppBar title={"Admin"}/></MemoryRouter>);

beforeEach(() => {
    mockAuth.user = { uid: "u1", displayName: "Ada" };
});

describe("the app bar's user menu", () => {
    it("is a tab stop, named in the panel's language, and opens on Enter", () => {
        renderBar();
        const trigger = screen.getByRole("button", { name: "user_menu" });
        expect(trigger.tabIndex).toBe(0);

        trigger.focus();
        expect(document.activeElement).toBe(trigger);
        fireEvent.keyDown(trigger, { key: "Enter" });
        expect(screen.getByRole("menuitem", { name: "log_out" })).toBeTruthy();
    });

    it("has a whole first character for its initial, an emoji included", () => {
        mockAuth.user = { uid: "u1", displayName: "🦊 Ada" };
        renderBar();
        // Half of one is drawn as a box or a question mark.
        expect(screen.getByRole("button", { name: "user_menu" }).textContent).toBe("🦊");
    });

    it("is not there for nobody: it would be a stop with nothing to see", () => {
        mockAuth.user = null;
        renderBar();
        expect(screen.queryByRole("button", { name: "user_menu" })).toBeNull();
    });
});
