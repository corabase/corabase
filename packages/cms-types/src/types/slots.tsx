import React from "react";

import type { CollectionActionsProps, SelectionController, TableController } from "../collections";
import type { PluginFormActionProps, PluginGenericProps, PluginHomePageActionsProps, PluginHomePageAdditionalCardsProps } from "./plugins";
import type { Property } from "./properties";
import type { CorabaseContext } from "../corabase_context";
import type { AdminCollection } from "@corabase/cms-types";
import type { WhereFilterOp } from "@corabase/types";
import type { SidePanelBindingProps } from "../controllers/side_panel_controller";

/**
 * The places that hold one built-in part, which a contribution replaces or
 * wraps: the screens, panels and pieces the admin draws on its own.
 *
 * A contribution to one of these is handed the part's props and, as
 * `OriginalComponent`, what it stands in for — the built-in part, or the
 * contribution applied before it. Render `OriginalComponent` to keep it and
 * add around it; leave it out to replace it. Copying a built-in part's source
 * into a project and contributing the copy is how a part is changed beyond
 * what its props allow.
 *
 * `@corabase/cms` adds the parts whose props it declares (`shell.app-bar`,
 * `row.form`, …) to this interface, so every name is here once the program
 * imports it.
 *
 * @group Plugins
 */
export interface PartSlotRegistry {
    /** The content-mode home page. */
    "home.page": HomePageSlotProps;
    /** The Studio landing page. */
    "studio.home": HomePageSlotProps;
    /** What a collection shows when it has no rows. */
    "collection.empty-state": CollectionEmptyStateProps;
    /** One column's filter input in the filters dialog. */
    "collection.filter-field": FilterFieldBindingProps;
    /** The side panel a row opens in, holding its form or detail view. */
    "row.side-panel": SidePanelBindingProps;
}

/**
 * Registry mapping slot names to their component prop types.
 * Each key represents a place in the admin where a component goes: the slots
 * declared here add to the place, and the ones in {@link PartSlotRegistry}
 * stand in for the part that is there.
 * @group Plugins
 */
export interface SlotRegistry extends PartSlotRegistry {
    // ── Home page ─────────────────────────────────────────────────────
    "home.actions": PluginGenericProps;
    "home.cards": PluginHomePageAdditionalCardsProps;
    "home.children.start": PluginGenericProps;
    "home.children.end": PluginGenericProps;
    /** Compact widget rendered inline in a home page collection card. */
    "home.card.widget": HomeCardWidgetSlotProps;
    "home.collection.actions": PluginHomePageActionsProps;

    // ── Navigation / Drawer ───────────────────────────────────────────
    /** Rendered below the logo in the sidebar drawer. */
    "navigation.header": NavigationSlotProps;
    /** Rendered above the collapse toggle at the bottom of the drawer. */
    "navigation.footer": NavigationSlotProps;

    // ── Collection view ───────────────────────────────────────────────
    "collection.actions": CollectionActionsProps;
    "collection.actions.start": CollectionActionsProps;
    "collection.header.action": CollectionHeaderActionProps;
    "collection.add-column": CollectionAddColumnProps;
    "collection.error": CollectionErrorProps;
    /** Extra widgets rendered inside the collection toolbar row. */
    "collection.toolbar": CollectionToolbarProps;
    /** Widgets rendered above the collection table. */
    "collection.widgets": CollectionWidgetsSlotProps;

    // ── Row form ──────────────────────────────────────────────────────
    "form.actions": PluginFormActionProps;
    "form.actions.top": PluginFormActionProps;
    /** Rendered before the form title / field list. */
    "form.before": PluginFormActionProps;
    /** Rendered after the form field list. */
    "form.after": PluginFormActionProps;

    // ── Row actions ───────────────────────────────────────────────────
    /** Per-row actions in collection tables, beside the built-in row tools. */
    "row.actions": RowActionsSlotProps;

    // ── Field decoration ──────────────────────────────────────────────
    /** Inject UI before an individual form field. */
    "field.before": RowFieldSlotProps;
    /** Inject UI after an individual form field. */
    "field.after": RowFieldSlotProps;

    // ── Global / Shell ────────────────────────────────────────────────
    /** Cross-collection search, rendered in the app bar beside the breadcrumbs. */
    "global.search": GlobalSearchProps;
    /** Top-level actions, rendered at the end of the app bar. */
    "shell.toolbar": ShellToolbarProps;

    // ── Kanban ────────────────────────────────────────────────────────
    "kanban.setup": KanbanSetupProps;
    "kanban.add-column": KanbanAddColumnProps;
}

/**
 * Slots this build declares but renders nowhere. **Empty, and meant to stay so.**
 *
 * It held seven of twenty-nine. Each appeared in {@link SlotRegistry}, had a
 * props interface, and had a row in the public slot reference alongside the
 * ones that work — so a plugin author picked one off the table, registered a
 * component, saw nothing, and had no way to tell whether the fault was theirs.
 *
 * Five were implemented: `field.before` and `field.after` render
 * in `PropertyFieldBinding` (the one component every form field goes through),
 * `row.actions` in `CollectionRowActions`, and `global.search` and
 * `shell.toolbar` in `DefaultAppBar`. Two were removed, because nothing was
 * missing that a declared slot would have supplied:
 *
 * - **`collection.filter-panel`** described a filter sidebar the admin does not
 *   have. Rendering it meant inventing a region, which is a feature and not a
 *   slot; `collection.toolbar` and `collection.widgets` are the declared places
 *   for filter UI beside a table, and both work.
 * - **`dashboard.widget`** took `{ context }` and nothing else, so it carried
 *   no position on a page that already has four positions —
 *   `home.children.start`, `home.children.end`, `home.cards` and
 *   `home.card.widget`.
 *
 * This is a statement of fact, not a wish list: `slot-render-sites.test.ts`
 * derives the same set by scanning for render sites and fails when the two
 * disagree — in *both* directions. So a slot declared without a render site
 * has to be added back here, at which point `Corabase` warns anyone who registers
 * for it, which is the whole point.
 */
export const UNRENDERED_SLOTS = [] as const satisfies readonly (keyof SlotRegistry)[];

/**
 * Valid slot names for UI extension points.
 * @group Plugins
 */

export type SlotName = keyof SlotRegistry;

/**
 * The slots that hold one built-in part, which a contribution replaces or wraps.
 * @group Plugins
 */
export type PartSlotName = keyof PartSlotRegistry;

/**
 * The slots drawn outside any collection — the shell, the navigation, the home
 * pages and the sign-in screen — which only the app's own contributions reach
 * (`<Corabase slots>` and plugins), not a collection's.
 * @group Plugins
 */
export type AppSlotName = Extract<SlotName,
    | `shell.${string}`
    | `navigation.${string}`
    | `home.${string}`
    | `studio.${string}`
    | `auth.${string}`
    | `global.${string}`>;

/**
 * The slots a collection's own contributions reach (`slots` in
 * `customizeTable`): every place drawn inside one of its views.
 * @group Plugins
 */
export type CollectionSlotName = Exclude<SlotName, AppSlotName>;

/**
 * What a component contributed to slot `K` is handed: the slot's props and,
 * for a part slot, `OriginalComponent` — what the contribution stands in for.
 * @group Plugins
 */
export type SlotComponentProps<K extends SlotName> = K extends PartSlotName
    ? SlotRegistry[K] & {
        /**
         * The part this contribution stands in for: the built-in one, or the
         * contribution applied before this one. Render it to keep it; leave it
         * out to replace it.
         */
        OriginalComponent: React.ComponentType<GivenSlotProps<K>>;
    }
    : SlotRegistry[K];

/**
 * What draws a slot gives it: the slot's props, without having to fill in a
 * name a prop had before. A contribution is handed both.
 * @group Plugins
 */
export type GivenSlotProps<K extends SlotName> = [OldRequiredProp<SlotRegistry[K]>] extends [never]
    ? SlotRegistry[K]
    : Omit<SlotRegistry[K], OldRequiredProp<SlotRegistry[K]>> & Partial<Pick<SlotRegistry[K], OldRequiredProp<SlotRegistry[K]>>>;

/** The required props of `P` that say again, under the name it had before, what another one says. */
type OldRequiredProp<P> = keyof P & (
    | (P extends { parentRowIds: unknown; parentEntityIds: unknown } ? "parentEntityIds" : never)
    | (P extends { rowId: unknown; entityId: unknown } ? "entityId" : never)
    | (P extends { adminRow: unknown; entity: unknown } ? "entity" : never)
);

/**
 * A single UI component contribution to a named slot.
 * @group Plugins
 */
export interface SlotContribution<K extends SlotName = SlotName> {
    /**
     * Which slot to contribute to.
     */
    slot: K;

    /**
     * The component to render in the slot, taking that slot's props.
     *
     * In a slot that adds to a place, every contribution renders, in `order`.
     * In a part slot ({@link PartSlotName}) the contribution stands in for the
     * part and is handed it as `OriginalComponent`: contributions apply in
     * `order`, each to what the one before it left, the app's first and a
     * collection's on top.
     *
     * Checked against the slot's props where it is declared, so a component
     * written against another slot's props is an error there, not `undefined`
     * at render. A mixed list is {@link AnySlotContribution}.
     */
    Component: React.ComponentType<SlotComponentProps<K>>;

    /**
     * Additional props to merge into the slot props before rendering.
     */
    props?: Record<string, unknown>;

    /**
     * Ordering hint. Lower values render first, or in a part slot apply
     * first. Defaults to 50.
     */
    order?: number;
}

/**
 * A contribution to *some* slot, checked against that slot.
 *
 * `SlotContribution[]` cannot be the type of a mixed list: with `K` left at its
 * default the props become the union of every slot's, and a component is
 * contravariant in its props, so nothing satisfies it. Distributing the union
 * over the slot names instead gives one member per slot, and TypeScript picks
 * the member whose `slot` matches — which is what makes
 * `{ slot: "collection.actions", Component: WrongProps }` an error at the
 * declaration rather than a silent `undefined` at render.
 *
 * @group Plugins
 */
export type AnySlotContribution = { [K in SlotName]: SlotContribution<K> }[SlotName];

/**
 * A contribution to a slot a collection's own contributions reach: what
 * `slots` in `customizeTable` takes.
 *
 * @group Plugins
 */
export type AnyCollectionSlotContribution = { [K in CollectionSlotName]: SlotContribution<K> }[CollectionSlotName];

// ── Prop interfaces for slots ─────────────────────────────────────────

/**
 * Props for `navigation.header` and `navigation.footer` slots.
 * @group Plugins
 */
export interface NavigationSlotProps {
    drawerOpen: boolean;
    drawerHovered: boolean;
    context: CorabaseContext;
}

/**
 * Props for the `collection.toolbar` slot.
 * @group Plugins
 */
export interface CollectionToolbarProps {
    path: string;
    collection: AdminCollection;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    tableController: TableController;
    selectionController: SelectionController;
}

/**
 * Props for the `collection.empty-state` slot.
 * @group Plugins
 */
export interface CollectionEmptyStateProps {
    path: string;
    collection: AdminCollection;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    /** The user may create a row here, and no search or filter narrows the view. */
    canCreate: boolean;
    /** Open the form for a new row. */
    onNewClick?: () => void;
    /** A search is narrowing the view. */
    isSearching: boolean;
    /** A search or a filter the user applied is narrowing the view. */
    isFiltered: boolean;
    /** The search, `""` when there is none. */
    searchString: string;
}

/**
 * Props for the `home.page` and `studio.home` slots: none. A home page reads
 * what it shows with the hooks.
 * @group Plugins
 */
export type HomePageSlotProps = object;

/**
 * Props for the `collection.header.action` slot.
 * @group Plugins
 */
export interface CollectionHeaderActionProps {
    property: Property;
    propertyKey: string;
    path: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    /** Whether the pointer is over the header, or the keyboard on one of its controls. */
    onHover: boolean;
    collection: AdminCollection;
    tableController: TableController;
}

/**
 * Props for the `collection.add-column` slot.
 * @group Plugins
 */
export interface CollectionAddColumnProps {
    path: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    collection: AdminCollection;
    tableController: TableController;
}

/**
 * Props for the `collection.error` slot.
 * @group Plugins
 */
export interface CollectionErrorProps {
    path: string;
    collection: AdminCollection;
    parentCollectionSlugs?: string[];
    parentRowIds?: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds?: string[];
    error: Error;
}

/**
 * Props for the `kanban.setup` slot.
 * @group Plugins
 */
export interface KanbanSetupProps {
    collection: AdminCollection;
    fullPath: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
}

/**
 * Props for the `kanban.add-column` slot.
 * @group Plugins
 */
export interface KanbanAddColumnProps {
    collection: AdminCollection;
    fullPath: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    columnProperty: string;
}

// ── New slot prop interfaces ──────────────────────────────────────────

/**
 * Props for the `row.actions` slot.
 *
 * Rendered per row in a collection table, in the same hover overlay as the
 * built-in row actions — beside `edit` and the collapsed action menu.
 *
 * `collection`, `path` and `selectionController` are optional because the
 * render site's own are: a table can be shown without selection enabled, and a
 * relation picker renders rows with no collection path behind them. A slot
 * declaring them required would have promised a row's address that a row does
 * not always have.
 *
 * @group Plugins
 */
export interface RowActionsSlotProps {
    /**
     * The row's record as the server sends it — dates as ISO strings, a
     * belongsTo as its foreign-key column, `id` only where the table has that column.
     */
    row: Record<string, unknown>;
    id: string | number;
    path?: string;
    collection?: AdminCollection;
    selectionController?: SelectionController;
    context: CorabaseContext;
}

/**
 * Props for the `field.before` and `field.after` slots.
 *
 * Rendered around every form field, from the one component every field goes
 * through — so a contribution appears beside a string field and a date field
 * alike.
 *
 * `collection` is optional: a field can be rendered outside a collection form
 * (an array item's inner property, a custom view that binds a property
 * directly), and those are the same fields. `propertyKey` may be a nested name
 * such as `address.street` or `friends[2]`, exactly as the field itself sees it.
 *
 * @group Plugins
 */
export interface RowFieldSlotProps {
    propertyKey: string;
    property: Property;
    path: string;
    /** The record's id; absent while it is new. */
    id?: string | number;
    collection?: AdminCollection;
    context: CorabaseContext;
}

/**
 * Props for the `global.search` slot.
 *
 * Rendered in the app bar after the breadcrumbs and before the spacer — where
 * a search box goes. Takes only the context, so a contribution reads the
 * collections, the navigation and the client off it.
 *
 * @group Plugins
 */
export interface GlobalSearchProps {
    context: CorabaseContext;
}

/**
 * Props for the `shell.toolbar` slot.
 *
 * Rendered at the end of the app bar, with the language, theme and user
 * actions. Same props as {@link GlobalSearchProps}: the two are told apart by
 * where they render, not by what they are handed.
 *
 * @group Plugins
 */
export interface ShellToolbarProps {
    context: CorabaseContext;
}

/**
 * Props for `collection.widgets` slot.
 * Widgets rendered above the collection table.
 * @group Plugins
 */
export interface CollectionWidgetsSlotProps {
    path: string;
    collection: AdminCollection;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
}

/**
 * Props for `home.card.widget` slot.
 * Compact widget rendered inline in a home page collection card.
 * @group Plugins
 */
export interface HomeCardWidgetSlotProps {
    slug: string;
    collection: AdminCollection;
    context: CorabaseContext;
}

/**
 * Props for the `collection.filter-field` slot, and for a property's own filter
 * field (`property.ui.Filter`): what a filter input receives.
 *
 * The `operators` list is **already resolved**: it is the intersection of the
 * engine's {@link DataSourceCapabilities.filterOperators}, the property-type
 * defaults, and any `property.ui.filterOperators` narrowing. A custom field
 * should only offer operators from this list — anything else may throw at
 * query time on engines that cannot execute it.
 *
 * @example
 * ```tsx
 * function MyStatusFilter({ value, setValue, operators }: FilterFieldBindingProps) {
 *     return (
 *         <select
 *             value={value?.[1] as string ?? ""}
 *             onChange={e => setValue(e.target.value ? ["==", e.target.value] : undefined)}>
 *             <option value="">Any</option>
 *             <option value="active">Active</option>
 *             <option value="archived">Archived</option>
 *         </select>
 *     );
 * }
 * ```
 *
 * @group Plugins
 */
export interface FilterFieldBindingProps {
    /** Key of the property being filtered (the column id). */
    propertyKey: string;

    /**
     * The resolved property. For array properties this is the **item**
     * property (`property.of`), with `isArray` set to true.
     */
    property: Property;

    /** True when the underlying property is an array of `property`. */
    isArray: boolean;

    /**
     * Operators this field may offer, already narrowed by engine
     * capabilities, property-type defaults, and `property.ui.filterOperators`.
     */
    operators: readonly WhereFilterOp[];

    /** Current filter condition for this property, if any. */
    value?: [WhereFilterOp, unknown];

    /** Set (or clear, with `undefined`) the filter condition. */
    setValue: (value?: [WhereFilterOp, unknown]) => void;

    /** Display title for the field (usually the property name). */
    title?: string;

    /**
     * Coordination flags used by fields that open their own dialogs
     * (e.g. the reference picker hides the parent filters dialog).
     */
    hidden?: boolean;
    setHidden?: (hidden: boolean) => void;
}
