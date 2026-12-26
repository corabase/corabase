
import React, { MouseEventHandler, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseIdValues } from "@corabase/common";
import { FilterValues } from "@corabase/types";
import { CollectionSize, AdminCollection, AdminRow, resolvePrimaryKeys } from "@corabase/cms-types";

import {
    CollectionRowActions,
    CollectionTableBinding
} from "../CollectionTableBinding";
import {
    CollectionScopeProvider,
    useAuthController,
    useCustomizationController,
    useData,
    useDataTableController,
    usePermissions,
    useTranslation
} from "@corabase/app";
import { ErrorView } from "@corabase/app";
import { Button, DialogActions, PlusIcon, Typography, useElementWidth } from "@corabase/ui";
import { IconForView } from "@corabase/app";
import { useEntitySelectionController } from "../CollectionViewBinding/useSelectionController";
import { CollectionViewLayoutContext, LARGE_COLLECTION_WIDTH, useCollectionLargeLayout } from "../CollectionViewBinding/useCollectionLargeLayout";

import { useColumnIds } from "@corabase/app";
import { useSideDialogContext } from "../SideDialogs";
import { useAnalyticsController } from "@corabase/app";
import { useUrlController } from "../../hooks/navigation/contexts/UrlContext";
import { useSidePanel } from "../../hooks/useSidePanel";
import { findEntitiesByIds } from "../../util/find_entities_by_ids";
import { adminRowOfRow, rowOfAdminRow } from "@corabase/app";

/** Stable identity, so the effect that propagates the picks does not re-fire. */
const EMPTY_ENTITIES: AdminRow<any>[] = [];

/**
 * What {@link useSelectionDialog} and {@link SelectionTableBinding} take: a
 * collection to pick rows from, and what to do with the rows picked. The rows
 * are the server's, as `useRows` returns them, and each callback is handed
 * their ids beside them — the strings `selectedIds` and `useSidePanel().open`
 * take.
 *
 * @group Components
 */
export interface SelectionProps<M extends Record<string, unknown>> {

    /**
     * Allow multiple selection of values
     */
    multiselect?: boolean;

    /**
     * Entity collection config
     */
    collection?: AdminCollection<M>;

    /**
     * Absolute path of the collection.
     * May be not set if this hook is being used in a component and the path is
     * dynamic. If not set, the dialog won't open.
     */
    path: string;

    /**
     * The ids of the rows to show as selected, and first, when the dialog
     * opens.
     */
    selectedIds?: (string | number)[];

    /**
     * If `multiselect` is `false`: the row picked and its id, or `null` when
     * the selection is cleared.
     * @callback
     */
    onSingleRowSelected?(row: Record<string, unknown> | null, id: string | null): void;

    /**
     * If `multiselect` is `true`: the rows selected and their ids, on every tick.
     * A row given in `selectedIds` that is not read yet, or cannot be (deleted,
     * or not the user's to read), stays selected and holds its key columns only.
     * @callback
     */
    onMultipleRowsSelected?(rows: Record<string, unknown>[], ids: string[]): void;

    /**
     * Called once, with the rows finally selected and their ids, when the
     * user presses Done. A selected row that could not be read holds its key
     * columns only, as in `onMultipleRowsSelected`.
     *
     * `onMultipleRowsSelected` reports every tick as it happens, which is
     * right when the selection *is* the value (a reference field). Use this
     * one instead when acting on the selection writes something — linking
     * rows, say — so a row ticked and then unticked, or a selection cleared,
     * is never acted on.
     * @callback
     */
    onSelectionDone?(rows: Record<string, unknown>[], ids: string[]): void;

    /**
     * Allow selection of entities that pass the given filter only.
     */
    fixedFilter?: FilterValues<string>;

    /**
     * Use this description to indicate the user what to do in this dialog.
     */
    description?: React.ReactNode;

    /**
     * Maximum number of entities that can be selected.
     */
    maxSelection?: number;

}

/**
 * The admin's own picker props: {@link SelectionProps} over its `Entity` view
 * model, for the reference and relation fields, which build their values from
 * the records picked.
 *
 * @internal
 */
export interface EntitySelectionProps<M extends Record<string, unknown>> extends Omit<SelectionProps<M>,
    "selectedIds" | "onSingleRowSelected" | "onMultipleRowsSelected" | "onSelectionDone"> {
    selectedEntityIds?: (string | number)[];
    onSingleEntitySelected?(entity: AdminRow<any> | null): void;
    onMultipleEntitiesSelected?(entities: AdminRow<any>[]): void;
    onSelectionDone?(entities: AdminRow<M>[]): void;
}

/** A held row that has not been read: what its id says of it, and nothing else. */
function unreadRow(id: string | number, path: string, collection: AdminCollection<any>): AdminRow<any> {
    const keys = resolvePrimaryKeys(collection);
    let values: Record<string, unknown> = {};
    try {
        values = keys.length === 1 ? { [keys[0].fieldName]: id } : parseIdValues(id, keys);
    } catch {
        // Not an id of this collection; it stays held all the same.
    }
    return { id, path, values };
}

function idsOf(entities: AdminRow<any>[]): string[] {
    return entities.map((entity) => String(entity.id));
}

/**
 * Pick rows from a collection, in a table. You probably want to open it as a
 * side dialog with {@link useSelectionDialog}.
 *
 * @group Components
 */
export function SelectionTableBinding<M extends Record<string, unknown>>(props: SelectionProps<M>) {
    return <EntitySelectionTable<M> {...entitySelectionPropsOf(props)}/>;
}

/**
 * {@link SelectionProps} as the admin's own picker takes them: each callback
 * handed the rows of the records picked.
 *
 * @internal
 */
export function entitySelectionPropsOf<M extends Record<string, unknown>>({
    selectedIds,
    onSingleRowSelected,
    onMultipleRowsSelected,
    onSelectionDone,
    ...props
}: SelectionProps<M>): EntitySelectionProps<M> {
    const collection = props.collection;
    return {
        ...props,
        selectedEntityIds: selectedIds,
        onSingleEntitySelected: onSingleRowSelected
            && ((entity) => onSingleRowSelected(entity ? rowOfAdminRow(entity, collection) : null, entity ? String(entity.id) : null)),
        onMultipleEntitiesSelected: onMultipleRowsSelected
            && ((entities) => onMultipleRowsSelected(entities.map((entity) => rowOfAdminRow(entity, collection)), idsOf(entities))),
        onSelectionDone: onSelectionDone
            && ((entities) => onSelectionDone(entities.map((entity) => rowOfAdminRow(entity, collection)), idsOf(entities)))
    };
}

/**
 * The admin's own picker, over its `Entity` view model.
 *
 * @internal
 */
export function EntitySelectionTable<M extends Record<string, unknown>>(
    props: EntitySelectionProps<M>
) {
    const { t } = useTranslation();
    if (!props.collection) {
        return <ErrorView
            error={t("could_not_find_collection")}/>
    }
    return <SelectionTableBindingInternal {...props} collection={props.collection} />;
}

function SelectionTableBindingInternal<M extends Record<string, unknown>>(
    {
        onSingleEntitySelected,
        onMultipleEntitiesSelected,
        onSelectionDone,
        multiselect,
        collection,
        path: pathInput,
        selectedEntityIds: selectedEntityIdsProp,
        description,
        fixedFilter,
        maxSelection
    }: EntitySelectionProps<M> & { collection: AdminCollection<M> }) {

    const sideDialogContext = useSideDialogContext();
    const sidePanelController = useSidePanel();
    const urlController = useUrlController();
    const analyticsController = useAnalyticsController();
    const { t } = useTranslation();

    const path = urlController.resolveDatabasePathsFrom(pathInput);

    const dataClient = useData();

    const [rowsDisplayedFirst, setEntitiesDisplayedFirst] = useState<AdminRow<any>[]>([]);

    // Explicitly `<M>`: the hook defaults to `Record<string, unknown>`, and the
    // controller is handed to a table typed `AdminSelectionController<M>`. `AdminRow<M>`
    // sits on both sides of that interface (`selectedEntities` out,
    // `toggleEntitySelection` in), so the default was never actually assignable
    // here — it only looked fine while the surrounding props gave TypeScript no
    // reason to bind `M` to this component's own parameter.
    const selectionController = useEntitySelectionController<M>();

    // The rows picked in this dialog.
    //
    // This surface never enters query mode: it offers no "select all matching",
    // because pointing a reference field at every row of a collection is not
    // something anyone means to do, and `maxSelection` could not be enforced
    // against a count nobody has read yet. Every write below goes through
    // `setSelectedEntities`, so the query branch is unreachable here.
    const selectedEntities = selectionController.selection.type === "entities"
        ? selectionController.selection.entities
        : EMPTY_ENTITIES;

    // Whether the person has picked anything since the dialog was given its
    // ids. What it opens with is the value already held: reporting that back
    // would rewrite the field before anything was picked.
    const pickedRef = useRef(false);
    // The selections reported and not handed back as the ids yet, oldest first.
    const reportedRef = useRef<string[]>([]);

    // Propagate selection changes to the parent callback.
    // This runs after the selectionController state updates, ensuring
    // we always send the correct, non-stale selection to the parent.
    useEffect(() => {
        if (!pickedRef.current || !multiselect) return;
        reportedRef.current.push(JSON.stringify(idsOf(selectedEntities)));
        onMultipleEntitiesSelected?.(selectedEntities);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reports a selection once, when it changes; a new callback is not a new pick
    }, [selectedEntities]);

    // The controller the rows' checkboxes tick.
    const toggleEntitySelection = selectionController.toggleEntitySelection;
    const rowSelectionController = useMemo(() => ({
        ...selectionController,
        toggleEntitySelection: (entity: AdminRow<M>, newSelectedState?: boolean) => {
            const selected = selectionController.isEntitySelected(entity);
            const adds = !selected && newSelectedState !== false;
            if (adds && maxSelection && selectedEntities.length >= maxSelection) return;
            pickedRef.current = true;
            toggleEntitySelection(entity, newSelectedState);
        }
    }), [selectionController, toggleEntitySelection, selectedEntities, maxSelection]);

    // By value: most call sites hand a new array on every render.
    const heldIds = useMemo(
        () => (selectedEntityIdsProp ?? []).filter(id => id !== undefined && id !== null && id !== ""),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- compared by value: most callers hand a new array on every render
        [JSON.stringify(selectedEntityIdsProp)]);

    /**
     * The selection opens on the held ids themselves, before their rows are
     * read: one that is deleted, not the caller's to read, or whose read fails
     * stays selected until it is unticked or cleared.
     */
    useEffect(() => {
        // The caller handing back what was picked here, possibly after another
        // pick: the selection is already that, or ahead of it.
        const reported = reportedRef.current.indexOf(JSON.stringify(heldIds.map(String)));
        reportedRef.current = reported < 0 ? [] : reportedRef.current.slice(reported + 1);
        pickedRef.current = false;
        if (reported >= 0) return;
        selectionController.setSelection(prev => {
            const current = prev.type === "entities" ? prev.entities : [];
            if (current.length === heldIds.length && heldIds.every((id, i) => String(id) === String(current[i].id))) return prev;
            const byId = new Map(current.map(entity => [String(entity.id), entity]));
            return {
                type: "entities",
                entities: heldIds.map((id): AdminRow<any> => byId.get(String(id)) ?? unreadRow(id, path, collection))
            };
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens on new ids only; the controller is a new object after every pick
    }, [path, heldIds]);

    /**
     * Read the held rows, and put each in the selection for its id
     */
    useEffect(() => {
        let unmounted = false;
        if (heldIds.length > 0) {
            // One request per 1,000 ids, not one per id (see findEntitiesByIds).
            findEntitiesByIds(dataClient.table<M>(path), collection, heldIds)
                .then((found) => {
                    if (unmounted) return;
                    selectionController.setSelection(prev => prev.type === "entities" && found.size > 0
                        ? { ...prev, entities: prev.entities.map(entity => found.get(String(entity.id)) ?? entity) }
                        : prev);
                    // In the order given; an id with no row has none to show.
                    setEntitiesDisplayedFirst(heldIds
                        .map(id => found.get(String(id)))
                        .filter((e): e is AdminRow<any> => !!e));
                });
        } else {
            setEntitiesDisplayedFirst([]);
        }
        return () => {
            unmounted = true;
        };
    }, [dataClient, path, heldIds, collection, selectionController.setSelection]);

    const onClear = () => {
        analyticsController.onAnalyticsEvent?.("reference_selection_clear", {
            path
        });
        pickedRef.current = true;
        selectionController.setSelectedEntities([]);
        if (!multiselect && onSingleEntitySelected) {
            onSingleEntitySelected(null);
        }
    };

    const pick = useCallback((entity: AdminRow<any>) => {
        if (!multiselect && onSingleEntitySelected) {
            analyticsController.onAnalyticsEvent?.("reference_selected_single", {
                path,
                entityId: entity.id
            });
            onSingleEntitySelected(entity);
            sideDialogContext.close(false);
        } else {
            // For multiselect, delegate to the selection controller's toggle.
            // The useEffect above will propagate the change to onMultipleEntitiesSelected.
            analyticsController.onAnalyticsEvent?.("reference_selection_toggle", {
                path,
                entityId: entity.id
            });
            pickedRef.current = true;
            if (selectedEntities.some((e) => String(e.id) === String(entity.id))) {
                selectionController.setSelectedEntities(
                    selectedEntities.filter((item: AdminRow<any>) => String(item.id) !== String(entity.id))
                );
            } else {
                if (maxSelection && selectedEntities.length >= maxSelection) return;
                selectionController.setSelectedEntities([...selectedEntities, entity]);
            }
        }
    }, [multiselect, onSingleEntitySelected, analyticsController, path, sideDialogContext, selectionController, selectedEntities, maxSelection]);

    const onRowClick = useCallback(
        (row: Record<string, unknown>, id: string) => pick(adminRowOfRow(row, id, path, collection)),
        [pick, path, collection]);

    // create a new entity from within the reference dialog
    const onNewClick = () => {
        analyticsController.onAnalyticsEvent?.("reference_selection_new_entity", {
            path
        });
        sidePanelController.open({
            path: path,
            collection,
            // No URL, for the reason `RelationSelector` does the same: this
            // panel is a step inside the selection dialog, which is itself a
            // step inside whatever form opened it. `useUnsavedChangesDialog`
            // blocks on a *pathname* change, and this panel's path is a
            // different collection from the one being edited — so closing it
            // raced the panel clearing its own dirty flag and answered a
            // successful save with "There are unsaved changes", leaving the URL
            // on the target collection. A record that does not exist yet has no
            // address worth restoring anyway.
            updateUrl: false,
            onSaved: ({ row, id }) => {
                const entity = adminRowOfRow(row, id, path, collection);
                setEntitiesDisplayedFirst([entity, ...rowsDisplayedFirst]);
                pick(entity);
            },
            closeOnSave: true
        });
    };

    const tableRowActionsBuilder = ({
        adminRow: entity,
        size,
        width,
        frozen
    }: {
        adminRow: AdminRow<any>,
        size: CollectionSize,
        width: number,
        frozen?: boolean
    }) => {
        const isSelected = selectionController.isEntitySelected(entity);
        return <CollectionRowActions
            width={width}
            frozen={frozen}
            adminRow={entity}
            size={size}
            isSelected={isSelected}
            selectionEnabled={multiselect}
            hideId={collection?.hideIdFromCollection}
            path={path}
            selectionController={rowSelectionController}
            openRowMode={"side_panel"}
        />;

    };

    const onDone = useCallback((event: React.SyntheticEvent) => {
        event.stopPropagation();
        onSelectionDone?.(selectedEntities);
        sideDialogContext.close(false);
    }, [sideDialogContext, onSelectionDone, selectedEntities]);

    const displayedColumnIds = useColumnIds(collection, false);

    const tableController = useDataTableController<M>({
        path,
        collection,
        rowsDisplayedFirst,
        fixedFilter,
        updateUrl: false
    });

    // The picker lays its table out by its own width, as a collection view
    // does: a dialog is narrow in a wide window.
    const [measureRef, width] = useElementWidth<HTMLDivElement>();
    const large = width > 0 ? width >= LARGE_COLLECTION_WIDTH : undefined;

    return (

        <CollectionScopeProvider collection={collection}>
        <CollectionViewLayoutContext.Provider value={large}>
        <div className="@container/collection flex flex-col h-full" ref={measureRef}>

            <div className="grow">
                {rowsDisplayedFirst &&
                    <CollectionTableBinding
                        additionalFields={collection.additionalFields}
                        displayedColumnIds={displayedColumnIds}
                        onRowClick={onRowClick}
                        tableController={tableController}
                        enablePopupIcon={false}
                        tableRowActionsBuilder={tableRowActionsBuilder}
                        openRowMode={"side_panel"}
                        title={<Typography variant={"subtitle2"} className={"flex flex-row gap-2"}>
                            <IconForView
                                size={"small"}
                                collectionOrView={collection}
                                className={"text-surface-300 dark:text-surface-600"}/>
                            {collection.singularName
                                ? t("select_specific", { name: collection.singularName })
                                : t("select_from", { name: collection.name })}
                        </Typography>}
                        defaultSize={collection.defaultSize}
                        properties={collection.properties}
                        fixedFilter={fixedFilter}
                        inlineEditing={false}
                        selectionController={rowSelectionController}
                        actions={<EntitySelectionDialogActions
                            collection={collection}
                            path={path}
                            onNewClick={onNewClick}
                            onClear={onClear}/>
                        }
                    />}
            </div>
            <DialogActions translucent={false}>
                {description &&
                    <Typography variant={"body2"}
                        className="grow text-left">
                        {description}
                    </Typography>}
                <Button
                    onClick={onDone}
                    variant="filled">
                    {t("done")}
                </Button>
            </DialogActions>
        </div>
        </CollectionViewLayoutContext.Provider>
        </CollectionScopeProvider>

    );

}

function EntitySelectionDialogActions({
    collection,
    path,
    onClear,
    onNewClick
}: {
    collection: AdminCollection<any>,
    path: string,
    onClear: () => void,
    onNewClick: () => void
}) {

    const { canCreate } = usePermissions();

    const largeLayout = useCollectionLargeLayout();
    const { t } = useTranslation();

    const onClick: MouseEventHandler<HTMLButtonElement> | undefined = onNewClick
        ? (e) => {
            e.preventDefault();
            onNewClick();
        }
        : undefined;
    const addButton = canCreate(collection, path) &&
        onClick && (largeLayout
            ? <Button
                onClick={onClick}
                startIcon={<PlusIcon/>}>
                {t("add_specific", { name: collection.singularName ?? collection.name })}
            </Button>
            : <Button
                onClick={onClick}>
                <PlusIcon/>
            </Button>);

    return (
        <>
            <Button onClick={onClear}
                variant={"text"}>
                {t("clear")}
            </Button>
            {addButton}
        </>
    );
}
