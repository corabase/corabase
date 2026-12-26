import type { User } from "@corabase/types";
import type {
    AdminCollection,
    CollectionActionsProps,
    AdminSelectionController,
    AdminTableController
} from "@corabase/cms-types";

/**
 * What an app gives one of the admin's collection actions it draws itself:
 * what its own action was handed, or props written with today's names only.
 *
 * @internal
 */
export type GivenActionProps<M extends Record<string, unknown>, USER extends User> =
    Omit<CollectionActionsProps<M, USER>, "parentEntityIds"> & {
        /** @deprecated Use `parentRowIds` instead. */
        parentEntityIds?: string[];
    };

/**
 * What the admin's own collection actions (export, the collection editor's
 * gear) are handed: an app's {@link CollectionActionsProps} with the view's
 * controllers in the admin's view model, which they read records from.
 *
 * @internal
 */
export type BuiltInCollectionActionProps<
    M extends Record<string, unknown> = Record<string, unknown>,
    USER extends User = User,
    EC extends AdminCollection<M> = AdminCollection<M>
> = Omit<CollectionActionsProps<M, USER, EC>, "selectionController" | "tableController" | "parentEntityIds"> & {
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds?: string[];
    selectionController: AdminSelectionController<M>;
    tableController: AdminTableController<M>;
};
