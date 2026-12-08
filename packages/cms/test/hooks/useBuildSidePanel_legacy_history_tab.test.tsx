/**
 * @jest-environment jsdom
 *
 * The history tab's value was `__rebase_history` before the rename to
 * Corabase and is `__corabase_history` since. An address naming the old value
 * opens the history tab; a table whose `defaultSelectedView` names it (a
 * customization written before 0.39 and never touched) did not: the old value
 * went through to the panel as written, matched no tab, and the record opened
 * on its form.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type {
    AdminCollection,
    SideDialogPanelProps,
    SideDialogsController,
    SidePanelBindingProps,
    UrlController
} from "@corabase/cms-types";

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useLargeLayout: () => true,
        useCustomizationController: () => ({}),
        useComponentOverride: (_key: string, fallback: unknown) => fallback
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { buildSidePanelsFromUrl, useBuildSidePanel } from "../../src/hooks/useBuildSidePanel";
import { useBuildUrlController } from "../../src/hooks/navigation/useBuildUrlController";
import { HISTORY_TAB_VALUE, LEGACY_HISTORY_TAB_VALUE } from "../../src/util/view_constants";
import { fakeAuthController, fakeCollectionRegistry, fakeNavigationState } from "../helpers/fakes";

/** What a customization from before the rename wrote: the literal, not the constant. */
const OLD_LITERAL = "__rebase_history";

const asString: AdminCollection = { slug: "orders", name: "Orders", properties: {}, defaultSelectedView: OLD_LITERAL };
const asBuilder: AdminCollection = {
    slug: "invoices",
    name: "Invoices",
    properties: {},
    defaultSelectedView: ({ status }) => status === "existing" ? OLD_LITERAL : undefined
};
const current: AdminCollection = { slug: "notes", name: "Notes", properties: {}, defaultSelectedView: HISTORY_TAB_VALUE };
const custom: AdminCollection = { slug: "tasks", name: "Tasks", properties: {}, defaultSelectedView: "activity" };

const registry = fakeCollectionRegistry([asString, asBuilder, current, custom]);

const panels: SideDialogPanelProps[] = [];

const sideDialogsController = {
    sidePanels: [],
    setSidePanels: () => undefined,
    close: () => undefined,
    open: (panel: SideDialogPanelProps | SideDialogPanelProps[]) => {
        panels.push(...(Array.isArray(panel) ? panel : [panel]));
    },
    replace: (panel: SideDialogPanelProps | SideDialogPanelProps[]) => {
        panels.push(...(Array.isArray(panel) ? panel : [panel]));
    }
} satisfies SideDialogsController;

function renderSidePanel() {
    return renderHook(() => {
        const urlController: UrlController = useBuildUrlController({
            basePath: "/",
            baseCollectionPath: "/c",
            collectionRegistryController: registry
        });
        return useBuildSidePanel(
            registry,
            urlController,
            fakeNavigationState({ loading: true }),
            sideDialogsController,
            fakeAuthController({ user: null })
        );
    }, {
        wrapper: ({ children }) => <MemoryRouter initialEntries={["/c/orders"]}>{children}</MemoryRouter>
    });
}

function panelRecord(panel: SideDialogPanelProps): SidePanelBindingProps | undefined {
    return panel.additional as SidePanelBindingProps | undefined;
}

describe("a defaultSelectedView naming the history tab by its pre-rename value", () => {

    beforeEach(() => {
        panels.length = 0;
        window.history.replaceState(null, "", "/c/orders");
    });

    it("the old value is still the literal a 0.38 customization holds", () => {
        expect(LEGACY_HISTORY_TAB_VALUE).toBe(OLD_LITERAL);
        expect(HISTORY_TAB_VALUE).not.toBe(OLD_LITERAL);
    });

    it.each([
        ["a string", asString],
        ["what a builder returns", asBuilder]
    ])("open() opens the panel on the history tab, at its current address (%s)", (_label, collection) => {
        const { result } = renderSidePanel();

        result.current.open({ path: collection.slug, id: "5", collection });

        expect(panelRecord(panels[0])?.selectedTab).toBe(HISTORY_TAB_VALUE);
        expect(panels[0].urlPath).toBe(`/c/${collection.slug}/5/${HISTORY_TAB_VALUE}#side`);
    });

    it("open() with the old value as the tab to select opens the history tab", () => {
        // What the row's edit action passes: it resolves the default itself.
        const { result } = renderSidePanel();

        result.current.open({ path: "orders", id: "5", collection: asString, selectedTab: OLD_LITERAL });

        expect(panelRecord(panels[0])?.selectedTab).toBe(HISTORY_TAB_VALUE);
        expect(panels[0].urlPath).toBe(`/c/orders/5/${HISTORY_TAB_VALUE}#side`);
    });

    it("replace() with the old value as the tab to select opens the history tab", () => {
        // What the side panel's own one-time correction passes: it resolves
        // the table's `defaultSelectedView` and hands the result to replace().
        const { result } = renderSidePanel();

        result.current.replace({ path: "orders", id: "5", collection: asString, selectedTab: OLD_LITERAL });

        expect(panelRecord(panels[0])?.selectedTab).toBe(HISTORY_TAB_VALUE);
        expect(panels[0].urlPath).toBe(`/c/orders/5/${HISTORY_TAB_VALUE}#side`);
    });

    it("a panel rebuilt from an address with no tab opens on the history tab", () => {
        for (const collection of [asString, asBuilder]) {
            const [panel] = buildSidePanelsFromUrl(`${collection.slug}/5`, registry.collections ?? [], false);
            expect(panel.id).toBe("5");
            expect(panel.selectedTab).toBe(HISTORY_TAB_VALUE);
        }
    });

    it("leaves the current value and a custom view's key as they are", () => {
        const { result } = renderSidePanel();

        result.current.open({ path: "notes", id: "5", collection: current });
        result.current.open({ path: "tasks", id: "5", collection: custom });

        expect(panelRecord(panels[0])?.selectedTab).toBe(HISTORY_TAB_VALUE);
        expect(panelRecord(panels[1])?.selectedTab).toBe("activity");
        expect(buildSidePanelsFromUrl("tasks/5", registry.collections ?? [], false)[0].selectedTab).toBe("activity");
    });
});
