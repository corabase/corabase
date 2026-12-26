import React, { PropsWithChildren } from "react";

import type { CollectionActionsProps } from "../collections";
import type { RowStatus } from "@corabase/types";
import type { Property } from "./properties";
import type { FormContext } from "./entity_views";
import type { CorabaseContext } from "../corabase_context";
import type { NavigationGroupMapping, AppView } from "../controllers/navigation";

import type { User } from "@corabase/types";
import type { AnySlotContribution } from "./slots";
import type { FieldProps } from "./fields";
import type { AdminCollection } from "@corabase/cms-types";

// ── Plugin ────────────────────────────────────────────────────────────

/**
 * Interface used to define plugins for Corabase.
 * Plugins contribute UI via **slots**, wrap subtrees with **providers**,
 * and inject behavioral logic via **hooks**.
 * @group Core
 */
export interface CorabasePlugin {
    /**
     * Unique key identifying this plugin.
     */
    key: string;

    /**
     * If true, no admin content is shown until this plugin finishes loading.
     */
    loading?: boolean;

    /**
     * UI slot contributions rendered at the matching extension points.
     */
    slots?: AnySlotContribution[];

    /**
     * HOC providers wrapping root or form content.
     * Providers with `scope: "root"` wrap the entire admin below CorabaseContext.
     * Providers with `scope: "form"` wrap each entity form/edit view.
     */
    providers?: PluginProvider[];

    /**
     * Behavioral hooks (non-UI) — collection modification, search blocking,
     * column reordering, navigation entries, etc.
     */
    hooks?: PluginHooks;

    /**
     * Field wrapping for custom field rendering (e.g. data enhancement).
     */
    fieldBuilder?: FieldBuilderConfig;

    /**
     * Views to be automatically added to the navigation.
     */
    views?: AppView[];

    /**
     * Optional lifecycle hooks. Called by the Corabase runtime
     * at appropriate points in the app lifecycle.
     */
    lifecycle?: PluginLifecycle;
}

// ── Provider ──────────────────────────────────────────────────────────

/**
 * A HOC provider that wraps a subtree of the admin.
 * @group Plugins
 */
export interface PluginProvider {
    /**
     * `"root"` — wraps the entire admin below CorabaseContext.
     * `"form"` — wraps each entity form / edit view.
     */
    scope: "root" | "form";

    /**
     * The provider component. Must accept `children`.
     * Typed loosely because extra props are passed via the `props` field;
     * strict signatures cause contravariance issues.
     */
    Component: React.ComponentType<PropsWithChildren<Record<string, unknown>>>;

    /**
     * Additional props passed to the Component.
     */
    props?: Record<string, unknown>;
}

// ── Hooks ─────────────────────────────────────────────────────────────

/**
 * Behavioral hooks that a plugin can provide.
 * These are non-UI extension points for modifying admin behavior.
 * @group Plugins
 */
export interface PluginHooks {
    /**
     * Modify a single collection before it is rendered (synchronous).
     */
    modifyCollection?: (collection: AdminCollection) => AdminCollection;

    /**
     * Modify, add or remove collections.
     */
    injectCollections?: (collections: AdminCollection[]) => AdminCollection[];

    /**
     * Callback called when columns are reordered via drag and drop.
     */
    onColumnsReorder?: (props: {
        fullPath: string;
        parentCollectionSlugs: string[];
        parentRowIds: string[];
        /** @deprecated Use `parentRowIds` instead. */
        parentEntityIds: string[];
        collection: AdminCollection;
        newPropertiesOrder: string[];
    }) => void;

    /**
     * Callback called when Kanban board columns are reordered.
     */
    onKanbanColumnsReorder?: (props: {
        fullPath: string;
        parentCollectionSlugs: string[];
        parentRowIds: string[];
        /** @deprecated Use `parentRowIds` instead. */
        parentEntityIds: string[];
        collection: AdminCollection;
        kanbanColumnProperty: string;
        newColumnsOrder: string[];
    }) => void;

    /**
     * Navigation entries contributed by this plugin.
     */
    navigationEntries?: NavigationGroupMapping[];

    /**
     * Callback when navigation entry order changes (e.g. drag-and-drop).
     */
    onNavigationEntriesUpdate?: (entries: NavigationGroupMapping[]) => void;

    /**
     * Allow reordering collections in the home page via drag and drop.
     */
    allowDragAndDrop?: boolean;
}

// ── Plugin Lifecycle ──────────────────────────────────────────────────

/**
 * Lifecycle hooks for plugins. Called by the Corabase runtime
 * at appropriate points in the app lifecycle.
 * @group Plugins
 */
export interface PluginLifecycle {
    /**
     * Called once, when auth first becomes ready: a user is signed in, or
     * sign-in was skipped. Can return a Promise for async initialization.
     */
    onMount?: (context: CorabaseContext) => void | Promise<void>;

    /**
     * Called when `<Corabase>` unmounts. Not on sign-out: the plugin stays
     * mounted across a change of user. Use this for cleanup (subscriptions,
     * timers, etc.).
     */
    onUnmount?: () => void;

    /**
     * Called on every change of user after `onMount`: the new user on a
     * sign-in, `null` on sign-out.
     */
    onAuthStateChange?: (user: User | null) => void;
}

// ── Field Builder ─────────────────────────────────────────────────────

/**
 * Configuration for wrapping form field components.
 *
 * Wrappers from several plugins compose, in plugin order: each plugin's `wrap`
 * is handed, as `params.Field`, the field as the plugins before it left it. The
 * first plugin's wrapper ends up closest to the field, the last one's
 * outermost.
 * @group Plugins
 */
export interface FieldBuilderConfig {
    /**
     * Returns a component wrapping `params.Field`, or null to leave it as it is.
     */
    wrap: <T>(params: PluginFieldBuilderParams) => React.ComponentType<FieldProps<Property>> | null;

    /**
     * Optional guard — return false to skip wrapping for this field.
     */
    enabled?: (params: PluginFieldBuilderParams) => boolean;
}

// ── Prop interfaces ───────────────────────────────────────────────────

/**
 * Props passed to home page collection card action components.
 * @group Models
 */
export interface PluginHomePageActionsProps<EP extends object = object, M extends Record<string, unknown> = Record<string, unknown>, USER extends User = User, EC extends AdminCollection<M> = AdminCollection<M>> {
    slug: string;
    collection: EC;
    context: CorabaseContext<USER>;
}

/**
 * Props passed to form action components in entity edit/form views.
 * @group Models
 */
export interface PluginFormActionProps<USER extends User = User, EC extends AdminCollection = AdminCollection> {
    /** The record's id; absent while it is new. */
    id?: string | number;
    path: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds: string[];
    status: RowStatus;
    collection: EC;
    disabled: boolean;
    formContext?: FormContext;
    context: CorabaseContext<USER>;
    openRowMode?: "side_panel" | "full_screen" | "split" | "dialog";
}

/**
 * Parameters passed to the field builder wrap function.
 * @group Models
 */
export type PluginFieldBuilderParams<M extends Record<string, unknown> = Record<string, unknown>, EC extends AdminCollection<M> = AdminCollection<M>> = {
    fieldConfigId: string;
    propertyKey: string;
    property: Property;
    /** The field to wrap: the built-in one, or the previous plugins' wrapper of it. */
    Field: React.ComponentType<FieldProps<Property, unknown, M>>;
    plugin: CorabasePlugin;
    path?: string;
    collection?: EC;
};

/**
 * Generic props passed to plugin components that just need admin context.
 * @group Models
 */
export interface PluginGenericProps<USER extends User = User> {
    context: CorabaseContext<USER>;
}

/**
 * Props for additional card components in the home page.
 * @group Models
 */
export interface PluginHomePageAdditionalCardsProps<USER extends User = User> {
    group?: string;
    context: CorabaseContext<USER>;
}
