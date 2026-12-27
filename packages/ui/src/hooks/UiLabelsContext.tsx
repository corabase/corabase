"use client";
import React, { createContext, useContext, useMemo } from "react";

/**
 * The words the kit itself puts on screen: the list and card views' notices,
 * the table's error title, the names of the search bar and of the fields'
 * buttons, the error boundary's page, the split view's back button and divider, the metric blocks' change and period phrases, and the
 * relative-time phrases of `formatRelativeTime`
 * (`@corabase/utils`).
 *
 * A label that carries a value is a function of it, so a translation can
 * choose its own plural form.
 */
export interface UiLabels {
    /** A list or card view that could not load its first page: "Error loading data: <message>". */
    errorLoadingData: (message: string) => string;
    /** A list or card view with no rows. */
    noEntriesFound: string;
    /** Under the last row of a list or card view: "All <count> records loaded". */
    allEntriesLoaded: (count: number) => string;
    /** The title of a table that could not load its rows. */
    error: string;
    /** The search bar's name, and its placeholder when none is given. */
    search: string;
    /** The search bar's clear button. */
    clearSearch: string;
    /** The button that empties a `MultiSelect`. */
    clear: string;
    /** The button that takes one value off a `MultiSelect`, read before the value: "Remove Draft". */
    remove: string;
    /** A row's or card's selection checkbox in the collection views. */
    select: string;
    /** The button that opens a time-of-day field's picker (`DateTimeField mode="time"`). */
    openTimePicker: string;
    /** The back button of a narrow `SplitView`, which returns from the detail to the master. */
    back: string;
    /** The divider between a `SplitView`'s master and detail. */
    resizeList: string;
    /** A rise, as a screen reader hears a `KpiChange`: "Up 12%". */
    changeUp: (change: string) => string;
    /** A fall, as a screen reader hears a `KpiChange`: "Down 12%". */
    changeDown: (change: string) => string;
    /** A figure that did not move, as a screen reader hears a `KpiChange`. */
    noChange: string;
    /** The figure a change is measured against, in a `KpiChange` tooltip: "Previous 30 days: $1,200". */
    previousPeriodValue: (days: number, value: string) => string;
    /** The window a `KpiGrid` names above its tiles: "Last 30 days". */
    lastDays: (days: number) => string;
    /** A chart with nothing to draw. */
    noData: string;
    /** A `TimeBars` bucket in which nothing was recorded — a gap, which is not a zero. */
    nothingRecorded: string;
    /** The heading of the dates column in a `TimeSeriesChart`'s screen-reader table. */
    date: string;
    /** An `Alert`'s dismiss button. */
    dismiss: string;
    /** A `CircularProgress`, as a screen reader hears it. */
    loading: string;
    /** A `ColorPicker`'s choice of no colour. */
    autoColor: string;
    /** The button that opens a date field's calendar. */
    openCalendar: string;
    /** The button that empties a `DateTimeField`. */
    clearDate: string;
    /** Under a `DateTimeField` whose value is not a date. */
    invalidDate: string;
    /** Under it, the value: "The provided value is: <value>". */
    providedValue: (value: string) => string;
    /** An `ErrorBoundary` in a tab opened before the last deploy. */
    newVersionAvailable: string;
    /** What to do about it. */
    newVersionDescription: string;
    /** An `ErrorBoundary` around a screen that was not loaded when the connection went. */
    offlineScreen: string;
    /** What to do about it. */
    offlineScreenDescription: string;
    /** An `ErrorBoundary` whose error has no message. */
    seeErrorInConsole: string;
    /** The small `ErrorBoundary`'s reload button. */
    reload: string;
    /** The full-page `ErrorBoundary`'s reload button. */
    reloadPage: string;
    /** The button that renders the children of an `ErrorBoundary` again. */
    tryAgain: string;
    /** The title of a full-page `ErrorBoundary` for a refused request. */
    accessDenied: string;
    /** The text under it. */
    accessDeniedDescription: string;
    /** The title of a full-page `ErrorBoundary` for any other error. */
    somethingWentWrong: string;
    /** The text under it. */
    somethingWentWrongDescription: string;
    /** The button that shows an error's own message. */
    technicalDetails: string;
    /** A `FileUpload` with no title or description of its own. */
    uploadFile: string;
    /** The placeholder of a `MultiSelect`'s search. */
    searchPlaceholder: string;
    /** A `MultiSelect` search that matches nothing. */
    noResultsFound: string;
    /** The option that picks every option of a `MultiSelect`. */
    selectAll: string;
    /** The name of a `Select` that was given none. */
    selectOption: string;
    /** The name of a `Sheet` that was given no title. */
    panel: string;
    /** The button before `Tabs` that do not fit. */
    scrollTabsLeft: string;
    /** The button after them. */
    scrollTabsRight: string;
    /** A web address inside a table's error message. */
    link: string;
    /** A table column's filter button, and the button that applies the filter. */
    filter: string;
    /** A table column's filter button: "Filter Price". */
    filterColumn: (column: string) => string;
    /**
     * What the next click on a table column's sort control will do, for its
     * tooltip and its name. An unlabelled arrow that means three things
     * depending on its state is a control you have to click to learn.
     * `position` is the column's place among several sort keys, from 0.
     */
    sortAction: (sort: "asc" | "desc" | undefined, position?: number) => string;
    /** A board column's add button: "Add to Done". */
    addTo: (column: string) => string;
    /** A board column that could not load its cards. */
    columnLoadFailed: string;
    /** A board column with no cards. */
    noItems: string;
    /** How to move an item with the keyboard, as a screen reader hears it on a drag handle. */
    dragInstructions: string;
    /**
     * The language the metric blocks write numbers and dates in, as a BCP 47
     * tag (`"de"`, `"pt-BR"`). The runtime's own when absent.
     */
    locale?: string;
    /** The phrases `formatRelativeTime` (`@corabase/utils`) takes as `labels`. */
    relativeTime: UiRelativeTimeLabels;
}

/** Relative-time phrases, as `formatRelativeTime`'s `labels` option takes them. */
export interface UiRelativeTimeLabels {
    justNow: string;
    inAMoment: string;
    minutesAgo: (count: number) => string;
    inMinutes: (count: number) => string;
    hoursAgo: (count: number) => string;
    inHours: (count: number) => string;
    daysAgo: (count: number) => string;
    inDays: (count: number) => string;
}

/** The English labels: exactly the strings the kit rendered before it took any. */
export const defaultUiLabels: UiLabels = {
    errorLoadingData: (message) => `Error loading data: ${message}`,
    noEntriesFound: "No records found",
    allEntriesLoaded: (count) => `All ${count} records loaded`,
    error: "Error",
    search: "Search",
    clearSearch: "Clear search",
    clear: "Clear",
    remove: "Remove",
    select: "Select",
    openTimePicker: "Open time picker",
    back: "Back",
    resizeList: "Resize the list",
    changeUp: (change) => `Up ${change}`,
    changeDown: (change) => `Down ${change}`,
    noChange: "No change",
    previousPeriodValue: (days, value) => (days === 1 ? `Previous day: ${value}` : `Previous ${days} days: ${value}`),
    lastDays: (days) => (days === 1 ? "Last day" : `Last ${days} days`),
    noData: "No data for this period",
    nothingRecorded: "Nothing recorded",
    date: "Date",
    dismiss: "Dismiss",
    loading: "Loading...",
    autoColor: "Auto (based on ID)",
    openCalendar: "Open calendar",
    clearDate: "Clear date",
    invalidDate: "Invalid date value for this field",
    providedValue: (value) => `The provided value is: ${value}`,
    newVersionAvailable: "New version available",
    newVersionDescription: "This app was updated while the tab was open, so part of it could not be loaded. Reload to continue.",
    offlineScreen: "You are offline",
    offlineScreenDescription: "This screen needs a connection the first time it opens. Reconnect, then reload the page.",
    seeErrorInConsole: "See the error in the console",
    reload: "Reload",
    reloadPage: "Reload page",
    tryAgain: "Try again",
    accessDenied: "Access denied",
    accessDeniedDescription: "You don't have permission to access this resource. Please check your account permissions or contact your administrator.",
    somethingWentWrong: "Something went wrong",
    somethingWentWrongDescription: "An unexpected error occurred. You can try reloading the page or going back.",
    technicalDetails: "Technical details",
    uploadFile: "Upload file",
    searchPlaceholder: "Search...",
    noResultsFound: "No results found.",
    selectAll: "(Select All)",
    selectOption: "Select an option",
    panel: "Panel",
    scrollTabsLeft: "Scroll tabs left",
    scrollTabsRight: "Scroll tabs right",
    link: "Link",
    filter: "Filter",
    filterColumn: (column) => `Filter ${column}`,
    sortAction: (sort, position) => {
        const rank = position !== undefined ? ` (sort key ${position + 1})` : "";
        const addKey = " — shift-click to add it under the current sort instead";
        if (sort === "asc") return `Sorted ascending${rank}. Click to sort descending.${addKey}`;
        if (sort === "desc") return `Sorted descending${rank}. Click to remove this sort.${addKey}`;
        return `Click to sort ascending.${addKey}`;
    },
    addTo: (column) => `Add to ${column}`,
    columnLoadFailed: "Could not load this column",
    noItems: "No items",
    dragInstructions: "To pick up a draggable item, press the space bar. While dragging, use the arrow keys to move the item. Press space again to drop the item in its new position, or press escape to cancel.",
    relativeTime: {
        justNow: "just now",
        inAMoment: "in a moment",
        minutesAgo: (count) => `${count}m ago`,
        inMinutes: (count) => `in ${count}m`,
        hoursAgo: (count) => `${count}h ago`,
        inHours: (count) => `in ${count}h`,
        daysAgo: (count) => `${count}d ago`,
        inDays: (count) => `in ${count}d`
    }
};

/** Not in the package's index: {@link useUiLabels} reads it, and a class component through its `Consumer`. */
export const UiLabelsContext = createContext<UiLabels>(defaultUiLabels);

export interface UiLabelsProviderProps {
    /** The labels to use; any left out keep their English default. */
    labels: Partial<Omit<UiLabels, "relativeTime">> & { relativeTime?: Partial<UiRelativeTimeLabels> };
    children: React.ReactNode;
}

/**
 * Gives the kit's own words in another language. `@corabase/app` mounts one
 * filled from its translations; without a provider the kit speaks English.
 *
 * @example
 * ```tsx
 * <UiLabelsProvider labels={{ noEntriesFound: "Nessun elemento" }}>
 *   <ListView …/>
 * </UiLabelsProvider>
 * ```
 */
export function UiLabelsProvider({ labels, children }: UiLabelsProviderProps) {
    const value = useMemo((): UiLabels => ({
        ...defaultUiLabels,
        ...labels,
        relativeTime: { ...defaultUiLabels.relativeTime, ...labels.relativeTime }
    }), [labels]);
    return <UiLabelsContext.Provider value={value}>{children}</UiLabelsContext.Provider>;
}

/** The labels in effect: the nearest {@link UiLabelsProvider}'s, or English. */
export function useUiLabels(): UiLabels {
    return useContext(UiLabelsContext);
}
