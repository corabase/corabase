import { HistoryIcon } from "@corabase/ui";
import React from "react";
import type { CollectionCustomView, CustomizationController, RowAction, RowCustomView } from "@corabase/cms-types";
import { VIEW_MODES } from "./view_mode";
import { HISTORY_TAB_VALUE, LEGACY_HISTORY_TAB_VALUE } from "./view_constants";

/**
 * Built-in entity views that are resolved by token name.
 * These are always available without needing to be registered
 * in the customization controller's rowViews array.
 */
const HISTORY_VIEW: RowCustomView = {
    key: HISTORY_TAB_VALUE,
    name: "History",
    tabComponent: React.createElement(HistoryIcon, { size: 20 }),
    position: "end"
};

/** What a view's breadcrumb calls it: the built-in one in the panel's language, an app's as the app wrote it. */
export function rowViewName(view: { key: string; name?: string }, t: (key: string) => string): string {
    return view.key === HISTORY_VIEW.key && view.name === HISTORY_VIEW.name
        ? t("record_history")
        : String(view.name ?? view.key);
}

const BUILTIN_ENTITY_VIEWS: Record<string, RowCustomView> = {
    [HISTORY_TAB_VALUE]: HISTORY_VIEW,
    // The token's name before the rename to Corabase.
    [LEGACY_HISTORY_TAB_VALUE]: HISTORY_VIEW
};

export function resolveRowView(
    entityView: string | RowCustomView<any>,
    contextEntityViews?: RowCustomView<any>[]
): RowCustomView<any> | undefined {
    if (typeof entityView === "string") {
        // Check built-in views first, then user-registered views
        return BUILTIN_ENTITY_VIEWS[entityView]
            ?? contextEntityViews?.find((entry) => entry.key === entityView);
    } else {
        return entityView;
    }
}

/**
 * Resolve a collection's `admin.customViews` into the views it can actually
 * render, dropping every entry that names a key nothing registered.
 *
 * Dropping is deliberate: an unresolvable key must not become a switcher entry
 * that renders a blank panel. It falls out of `enabledViews` too, so a user
 * whose saved view mode was removed lands on a built-in.
 */
export function resolveCollectionViews(
    customViews: (string | CollectionCustomView<any>)[] | undefined,
    contextCollectionViews?: CollectionCustomView<any>[]
): CollectionCustomView<any>[] {
    if (!customViews) return [];
    const resolved: CollectionCustomView<any>[] = [];
    const seen = new Set<string>();
    for (const entry of customViews) {
        const view = typeof entry === "string"
            ? contextCollectionViews?.find((candidate) => candidate.key === entry)
            : entry;
        // A custom view keyed "table" would shadow a built-in in the switcher
        // and be unreachable in the render chain, which checks built-ins first.
        if (!view || VIEW_MODES.includes(view.key) || seen.has(view.key)) continue;
        seen.add(view.key);
        resolved.push(view);
    }
    return resolved;
}

export function resolveRowAction<M extends Record<string, unknown>>(
    entityAction: string | RowAction<M>,
    contextEntityActions?: RowAction<M>[]
): RowAction<M> | undefined {
    if (typeof entityAction === "string") {
        return contextEntityActions?.find((entry) => entry.key === entityAction);
    } else {
        return entityAction;
    }
}

export function resolvedSelectedEntityView<M extends Record<string, unknown>>(
    customViews: (string | RowCustomView<M>)[] | undefined,
    customizationController: CustomizationController,
    selectedTab?: string,
    _canEdit?: boolean
) {
    const resolvedEntityViews = customViews
        ? customViews
              .map((e) => resolveRowView(e, (customizationController as { rowViews?: RowCustomView[] }).rowViews))
              .filter(Boolean)
              .filter((e) => (e as RowCustomView).key !== HISTORY_TAB_VALUE) as RowCustomView[]
        : [];

    const selectedEntityView = resolvedEntityViews.find((e) => e.key === selectedTab);
    const selectedSecondaryForm =
        customViews &&
        resolvedEntityViews
            .filter((e) => e.includeActions)
            .find((e) => e.key === selectedTab);
    return {
        resolvedEntityViews,
        selectedEntityView,
        selectedSecondaryForm
    };
}
