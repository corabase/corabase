/**
 * The part slots whose props `@corabase/cms` declares, added to
 * `PartSlotRegistry` in `@corabase/cms-types` so that every place has a name
 * and typed props once a program imports this package.
 *
 * Each slot holds one built-in part, drawn where the comment says. A
 * contribution (`{ slot, Component }` on `<Corabase slots>`, a plugin's
 * `slots`, or a table's `slots`) is handed the part's props and the part
 * itself as `OriginalComponent`. It is handed a required prop that was renamed
 * under both names, so one written against the old name reads it as before.
 */
import type { LoginViewProps } from "@corabase/app";
import type { WithOldNames } from "@corabase/cms-types";
import type { DefaultAppBarProps } from "../components/DefaultAppBar";
import type { DrawerProps } from "../components/app/Drawer";
import type { DrawerNavigationItemProps } from "../components/DrawerNavigationItem";
import type { DrawerNavigationGroupProps } from "../components/DrawerNavigationGroup";
import type { NavigationCardBindingProps } from "../components/HomePage/NavigationCardBinding";
import type { CollectionViewBindingProps } from "../components/CollectionViewBinding/CollectionViewBinding";
import type { CollectionTableBindingProps } from "../components/CollectionTableBinding/CollectionTableBindingProps";
import type { RowCardBindingProps } from "../components/CollectionViewBinding/EntityCardBinding";
import type { CollectionViewActionsProps } from "../components/CollectionViewBinding/CollectionViewActions";
import type { RowFormBindingProps } from "../form/EntityFormBinding";
import type { RowFormActionsProps } from "./components/EntityFormActionsProps";
import type { DetailViewBindingProps } from "../components/DetailViewBinding";
import type { RowPreviewBindingProps } from "../components/EntityPreviewBinding";
import type { MissingReferenceProps } from "../components/DefaultMissingReference";

declare module "@corabase/cms-types" {
    interface PartSlotRegistry {
        /** The top bar. There is none until a component is put here: `OriginalComponent` is the built-in bar. */
        "shell.app-bar": DefaultAppBarProps;
        /** The navigation drawer. */
        "shell.drawer": DrawerProps;
        /** One link in the drawer. */
        "navigation.item": DrawerNavigationItemProps;
        /** A collapsible group of links in the drawer. */
        "navigation.group": DrawerNavigationGroupProps;
        /** One collection's or view's card on the home page. */
        "home.collection-card": NavigationCardBindingProps;
        /** The sign-in screen, shown until someone is signed in. */
        "auth.login": LoginViewProps;
        /** A collection's whole page: its toolbar and every view mode. */
        "collection.view": CollectionViewBindingProps<Record<string, unknown>>;
        /** A collection's table view. */
        "collection.table": CollectionTableBindingProps<Record<string, unknown>>;
        /** One row's card in the card view. */
        "collection.card": WithOldNames<RowCardBindingProps, { entity: "adminRow" }>;
        /** The buttons at the end of a collection's toolbar; `collection.actions` contributions render inside it. */
        "collection.action-bar": WithOldNames<CollectionViewActionsProps<Record<string, unknown>>, { parentEntityIds: "parentRowIds" }>;
        /** A row's form. */
        "row.form": RowFormBindingProps<Record<string, unknown>>;
        /** The save and cancel bar of a row's form; `form.actions` contributions render inside it. */
        "form.action-bar": RowFormActionsProps;
        /** A row's page in the side panel or a route: identity bar, tabs, form. */
        "row.detail": WithOldNames<DetailViewBindingProps, { parentEntityIds: "parentRowIds"; entityId: "rowId" }>;
        /** A related row's chip, where a reference or relation is shown. */
        "row.preview": WithOldNames<RowPreviewBindingProps, { entity: "adminRow" }>;
        /** What a reference to an unregistered collection shows: nothing by default. */
        "row.missing-reference": MissingReferenceProps;
    }
}

export type { DrawerProps, MissingReferenceProps, NavigationCardBindingProps };
