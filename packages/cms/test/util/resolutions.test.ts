/**
 * @jest-environment jsdom
 */
import {
    resolveRowView,
    resolveRowAction,
    resolveCollectionViews,
    resolvedSelectedEntityView
} from "../../src/util/resolutions";
import type {
    RowCustomView,
    RowAction,
    CollectionCustomView,
    CustomizationController
} from "@corabase/cms-types";
import { fakeCustomization } from "../helpers/fakes";

// ---------------------------------------------------------------------------
// resolveRowView
// ---------------------------------------------------------------------------
describe("resolveRowView", () => {
    const view1: RowCustomView = { key: "overview",
name: "Overview",
Builder: jest.fn() };
    const view2: RowCustomView = { key: "analytics",
name: "Analytics",
Builder: jest.fn() };
    const contextViews = [view1, view2];

    it("returns the view object directly when not a string", () => {
        expect(resolveRowView(view1)).toBe(view1);
    });

    it("resolves a string key to a matching RowCustomView", () => {
        expect(resolveRowView("analytics", contextViews)).toBe(view2);
    });

    it("returns undefined when string key has no match", () => {
        expect(resolveRowView("missing", contextViews)).toBeUndefined();
    });

    it("returns undefined when string key and no context views provided", () => {
        expect(resolveRowView("overview", undefined)).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// resolveRowAction
// ---------------------------------------------------------------------------
describe("resolveRowAction", () => {
    const action1: RowAction = { key: "publish",
name: "Publish" } as RowAction;
    const action2: RowAction = { key: "archive",
name: "Archive" } as RowAction;
    const contextActions = [action1, action2];

    it("returns the action object directly when not a string", () => {
        expect(resolveRowAction(action1)).toBe(action1);
    });

    it("resolves a string key to a matching RowAction", () => {
        expect(resolveRowAction("archive", contextActions)).toBe(action2);
    });

    it("returns undefined when string key has no match", () => {
        expect(resolveRowAction("missing", contextActions)).toBeUndefined();
    });

    it("returns undefined when string key and no context actions provided", () => {
        expect(resolveRowAction("publish", undefined)).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// resolvedSelectedEntityView
// ---------------------------------------------------------------------------
describe("resolvedSelectedEntityView", () => {
    const view1: RowCustomView = {
        key: "overview",
        name: "Overview",
        Builder: jest.fn(),
        includeActions: false
    };

    const view2: RowCustomView = {
        key: "form",
        name: "Form",
        Builder: jest.fn(),
        includeActions: true
    };

    const mockCustomizationController = fakeCustomization({ rowViews: [view1, view2] });

    it("resolves all custom views", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController
        );
        expect(result.resolvedEntityViews).toHaveLength(2);
    });

    it("finds the selectedEntityView by tab key", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController,
            "overview"
        );
        expect(result.selectedEntityView).toBe(view1);
    });

    it("returns undefined selectedEntityView when tab key doesn't match", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController,
            "nonexistent"
        );
        expect(result.selectedEntityView).toBeUndefined();
    });

    it("returns undefined selectedEntityView when no tab is specified", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController
        );
        expect(result.selectedEntityView).toBeUndefined();
    });

    it("identifies selectedSecondaryForm as view with includeActions", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController,
            "form"
        );
        expect(result.selectedSecondaryForm).toBe(view2);
    });

    it("does not select secondary form for views without includeActions", () => {
        const result = resolvedSelectedEntityView(
            [view1, view2],
            mockCustomizationController,
            "overview"
        );
        expect(result.selectedSecondaryForm).toBeUndefined();
    });

    it("handles undefined customViews", () => {
        const result = resolvedSelectedEntityView(
            undefined,
            mockCustomizationController,
            "overview"
        );
        expect(result.resolvedEntityViews).toEqual([]);
        expect(result.selectedEntityView).toBeUndefined();
    });

    it("resolves string-referenced views via customizationController", () => {
        const result = resolvedSelectedEntityView(
            ["overview", "form"],
            mockCustomizationController,
            "form"
        );
        expect(result.resolvedEntityViews).toHaveLength(2);
        expect(result.selectedEntityView?.key).toBe("form");
        expect(result.selectedSecondaryForm?.key).toBe("form");
    });
});

// ---------------------------------------------------------------------------
// resolveCollectionViews
//
// This runs once per collection and everything downstream reads its output —
// the view switcher, `enabledViews`, and the checks on the URL param and the
// saved user config. Anything it lets through is a mode the render chain has
// to be able to draw.
// ---------------------------------------------------------------------------
describe("resolveCollectionViews", () => {
    const MapView: CollectionCustomView = { key: "map", name: "Map", Builder: () => null };
    const CalendarView: CollectionCustomView = { key: "calendar", name: "Calendar", Builder: () => null };

    it("returns nothing when the collection declares nothing", () => {
        expect(resolveCollectionViews(undefined)).toEqual([]);
        expect(resolveCollectionViews([])).toEqual([]);
    });

    it("keeps an inline view as it is", () => {
        expect(resolveCollectionViews([MapView])).toEqual([MapView]);
    });

    it("resolves a view named by key from the app registry", () => {
        expect(resolveCollectionViews(["map"], [MapView, CalendarView])).toEqual([MapView]);
    });

    it("drops a key nothing registered", () => {
        // Rather than becoming a switcher entry that renders a blank panel.
        expect(resolveCollectionViews(["map"], [CalendarView])).toEqual([]);
        expect(resolveCollectionViews(["map"])).toEqual([]);
    });

    it("refuses a view keyed as a built-in", () => {
        // The render chain checks the built-ins first, so a view keyed "table"
        // would sit in the switcher and never draw.
        const shadow = { key: "table", name: "Not the table", Builder: () => null };
        expect(resolveCollectionViews([shadow])).toEqual([]);
    });

    it("keeps the first of two views sharing a key", () => {
        const other = { key: "map", name: "Other map", Builder: () => null };
        expect(resolveCollectionViews([MapView, other])).toEqual([MapView]);
    });

    it("preserves declaration order", () => {
        expect(resolveCollectionViews(["calendar", "map"], [MapView, CalendarView])
            .map(v => v.key)).toEqual(["calendar", "map"]);
    });
});
