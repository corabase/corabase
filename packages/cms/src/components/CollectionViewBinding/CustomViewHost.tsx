import React, { useCallback, useMemo, useRef } from "react";
import type {
    AdminCollection,
    CollectionCustomViewParams,
    CollectionSize,
    AdminSelectionController,
    AdminTableController,
    ViewMode,
    AdminRow
} from "@corabase/cms-types";
import { adminRowOfRow, idOfRow, selectionControllerOf, tableControllerOf } from "@corabase/app";
import { renderBuilder } from "../../util/render_builder";

const NO_IDS: string[] = [];

/** What the view holds, in its own view model, for a custom view to be drawn from. */
export interface CustomViewHostProps<M extends Record<string, unknown>> {
    Builder: React.ComponentType<CollectionCustomViewParams<M>>;
    collection: AdminCollection<M>;
    tableController: AdminTableController<M>;
    path: string;
    parentCollectionSlugs?: string[];
    parentRowIds?: string[];
    onRowClick?: (entity: AdminRow<M>) => void;
    onNewClick?: () => void;
    canCreate?: boolean;
    selectionController?: AdminSelectionController<M>;
    selectionEnabled?: boolean;
    highlightedRows?: AdminRow<M>[];
    deletedEntities?: AdminRow<M>[];
    emptyComponent?: React.ReactNode;
    size?: CollectionSize;
    viewMode?: ViewMode;
}

/**
 * A custom view's `Builder`, handed what the view holds as an app's code
 * reads it: the rows as the server sends them, ids for what is highlighted
 * and deleted, and a click that takes a row.
 */
export function CustomViewHost<M extends Record<string, unknown>>({
    Builder,
    collection,
    tableController,
    path,
    parentCollectionSlugs,
    parentRowIds,
    onRowClick,
    onNewClick,
    canCreate,
    selectionController,
    selectionEnabled,
    highlightedRows,
    deletedEntities,
    emptyComponent,
    size,
    viewMode
}: CustomViewHostProps<M>) {
    const rowTableController = tableControllerOf(tableController, collection);
    const rowSelectionController = selectionController
        ? selectionControllerOf(selectionController, collection, path)
        : undefined;
    const highlightedIds = useMemo(
        () => highlightedRows?.length ? highlightedRows.map((entity) => String(entity.id)) : NO_IDS,
        [highlightedRows]);
    const deletedIds = useMemo(
        () => deletedEntities?.length ? deletedEntities.map((entity) => String(entity.id)) : NO_IDS,
        [deletedEntities]);

    // Through a ref, so the view is not redrawn when the handler is.
    const latest = useRef({ onRowClick, collection, path });
    latest.current = { onRowClick, collection, path };
    const hasClick = onRowClick !== undefined;
    const callRowClick = useCallback((row: Record<string, unknown>) => {
        const { onRowClick, collection, path } = latest.current;
        const id = idOfRow(row, collection);
        if (id === undefined) return;
        onRowClick?.(adminRowOfRow(row, id, path, collection) as AdminRow<M>);
    }, []);

    return renderBuilder(Builder, {
        collection,
        tableController: rowTableController,
        path,
        parentCollectionSlugs,
        parentRowIds,
        onRowClick: hasClick ? callRowClick : undefined,
        onNewClick,
        canCreate,
        selectionController: rowSelectionController,
        selectionEnabled,
        highlightedIds,
        deletedIds,
        emptyComponent,
        size,
        viewMode
    });
}
