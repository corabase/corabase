/**
 * @jest-environment jsdom
 */
/**
 * A component in the `shell.app-bar` or `shell.drawer` slot is drawn in the
 * frame, around the page. The Scaffold places its parts by a mark on their
 * type, which a component from the app has not got: a top bar was drawn inside
 * the page, over its first row and past the right edge of the window, and a
 * drawer lost its rail and its menu button.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { AnySlotContribution, CustomizationController, SlotComponentProps } from "@corabase/cms-types";

const layout = { large: true };

jest.mock("@corabase/app", () => {
    const actual = jest.requireActual("@corabase/app") as Record<string, unknown>;
    const overrides: Record<string, unknown> = {
        useAdminModeController: () => ({ mode: "cms" }),
        useLargeLayout: () => layout.large,
        useTranslation: () => ({ t: (key: string) => key }),
        ConnectionLostBanner: () => null,
        RlsSimulationBanner: () => null
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides) ? overrides[key] : actual[key as string]
    });
});
jest.mock("../../src/hooks/navigation/contexts/UrlContext", () => ({ useUrlController: () => ({ basePath: "/" }) }));
jest.mock("../../src/components/SideDialogs", () => ({ SideDialogs: () => null }));
jest.mock("../../src/components/AdminModeSyncer", () => ({ AdminModeSyncer: () => null }));
jest.mock("../../src/components/CommandPalette", () => ({ CommandPalette: () => null }));
jest.mock("../../src/components/DefaultDrawer", () => ({ DefaultDrawer: () => <nav>built-in drawer</nav> }));
jest.mock("../../src/components/DefaultAppBar", () => ({ DefaultAppBar: () => <header>built-in bar</header> }));

import { CustomizationControllerContext } from "@corabase/app";
import { CorabaseLayout } from "../../src/components/CorabaseLayout";

function renderWith(slots: AnySlotContribution[]) {
    const customization: CustomizationController = { plugins: [], resolvedSlots: slots, propertyConfigs: {} };
    return render(
        <MemoryRouter>
            <CustomizationControllerContext.Provider value={customization}><CorabaseLayout/></CustomizationControllerContext.Provider>
        </MemoryRouter>
    );
}

const page = () => screen.getByRole("main");

describe("the shell's parts, from the app", () => {
    it("a top bar is above the page, not in it", () => {
        const Bar = ({ OriginalComponent, ...props }: SlotComponentProps<"shell.app-bar">) => <OriginalComponent {...props}/>;
        renderWith([{ slot: "shell.app-bar", Component: Bar }]);
        expect(page().contains(screen.getByRole("banner"))).toBe(false);
    });

    it("a drawer is beside the page, and a phone still has the button that opens it", () => {
        const MyDrawer = () => <nav>my drawer</nav>;
        const { unmount } = renderWith([{ slot: "shell.drawer", Component: MyDrawer }]);
        expect(page().contains(screen.getByRole("navigation"))).toBe(false);
        unmount();

        layout.large = false;
        renderWith([{ slot: "shell.drawer", Component: MyDrawer }]);
        expect(screen.getByRole("button", { name: "open_menu" })).toBeTruthy();
    });

    it("a top bar takes its own height above the page, beside the drawer and not in its row", () => {
        // An ordinary <header>, with no position of its own, was one more
        // column of the frame's row: narrow, at the left, as tall as the window.
        layout.large = true;
        renderWith([{ slot: "shell.app-bar", Component: () => <header>my bar</header> }]);
        const box = screen.getByRole("banner").parentElement!;
        expect(box.nextElementSibling).toBe(page());
        expect(box.parentElement!.className).toMatch(/\bflex-col\b/);
        expect(box.contains(screen.getByText("built-in drawer"))).toBe(false);
    });

    it("the built-in drawer stays where it was", () => {
        layout.large = true;
        renderWith([]);
        expect(page().contains(screen.getByText("built-in drawer"))).toBe(false);
        expect(screen.queryByRole("banner")).toBeNull();
    });
});
