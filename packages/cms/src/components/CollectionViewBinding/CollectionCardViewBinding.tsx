
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { deepEqual as equal } from "fast-equals";
import { CollectionSize, AdminTableController, AdminSelectionController, AdminCollection, AdminRow } from "@corabase/cms-types";
import { RowCardBinding, RowCardBindingProps } from "./EntityCardBinding";
import {
    cls,
    CircularProgress,
    Typography,
    CardView
} from "@corabase/ui";
import { rowOfAdminRow, useRowClick, useSlotComponent } from "@corabase/app";
import { readRenamedProps } from "@corabase/cms-types";
import { HIGHLIGHTED } from "../../util/old_names";

export type CollectionCardViewBindingProps<M extends Record<string, unknown> = Record<string, unknown>> = {
    collection: AdminCollection<M>;
    tableController: AdminTableController<M>;
    /** A card was clicked: handed the row as the server sends it, and its id. */
    onRowClick?: (row: Record<string, unknown>, id: string) => void;
    /** @deprecated Use `onRowClick` instead: it is handed the row and its id, where this is handed the admin's view model of the record. */
    onEntityClick?: (entity: AdminRow<M>) => void;
    selectionController?: AdminSelectionController<M>;
    selectionEnabled?: boolean;
    /** The records drawn as selected, each as the admin holds it: `{ id, path, values }`. */
    highlightedRows?: AdminRow<M>[];
    /** @deprecated Use `highlightedRows` instead. */
    highlightedEntities?: AdminRow<M>[];
    emptyComponent?: React.ReactNode;
    onScroll?: (props: {
        scrollDirection: "forward" | "backward";
        scrollOffset: number;
        scrollUpdateWasRequested: boolean;
    }) => void;
    initialScroll?: number;
    /**
     * Size of the cards in the grid view.
     * - "xs": Extra small cards, most cards per row
     * - "s": Small cards
     * - "m": Medium cards (default)
     * - "l": Large cards
     * - "xl": Extra large cards, fewest cards per row
     */
    size?: CollectionSize;
    /** Draws a record's actions on its card; see {@link RowCardBindingProps.renderActions}. */
    renderActions?: (entity: AdminRow<M>) => React.ReactNode;
};

/**
 * Card grid view for displaying entities with infinite scroll.
 * Alternative to the CollectionTableBinding for visual browsing.
 */
export function CollectionCardViewBinding<M extends Record<string, unknown> = Record<string, unknown>>(given: CollectionCardViewBindingProps<M>) {
    const {
        collection,
        tableController,
        selectionController,
        selectionEnabled = true,
        highlightedRows,
        emptyComponent,
        onScroll,
        initialScroll,
        size = "m",
        renderActions
    } = readRenamedProps<CollectionCardViewBindingProps<M>>("CollectionCardViewBinding", given, HIGHLIGHTED);
    const rowClick = useRowClick("CollectionCardViewBinding", given, collection);
    const onRowClick = useMemo(
        () => rowClick && ((adminRow: AdminRow<M>) => rowClick(rowOfAdminRow(adminRow, collection), String(adminRow.id))),
        [rowClick, collection]);

    const ResolvedEntityCard = useSlotComponent("collection.card", RowCardBinding) as typeof RowCardBinding;

    // Memoised, so a page, a push or a tick draws the cards that changed. The
    // grid draws every loaded card, and drew every one again on each update:
    // the 41st page of 50 cards cost 4,050 card renders.
    const MemoisedCard = useMemo(
        () => React.memo<RowCardBindingProps<M>>(ResolvedEntityCard, areCardPropsEqual),
        [ResolvedEntityCard]);

    const {
        data,
        sparseData,
        onRowsRendered,
        dataLoading,
        noMoreToLoad,
        dataLoadingError,
        itemCount,
        setItemCount,
        pageSize = 50,
        paginationEnabled
    } = tableController;

    // The grid stops drawing cards when it goes (another view takes over):
    // say so, so the controller keeps every row held current again.
    useEffect(() => () => onRowsRendered?.(undefined), [onRowsRendered]);

    const handleEntityClick = useCallback((entity: AdminRow<M>) => {
        onRowClick?.(entity);
    }, [onRowClick]);

    // The handlers every card gets are the same two functions for the life of
    // the grid, reading what they need when they are called. One per card per
    // render — what `CardView` hands `renderCard` — would draw every card on
    // every update. The selection controller is a new object with each
    // selection, so it is read through the ref as well.
    const latest = useRef({ onRowClick, selectionController, selectionEnabled });
    latest.current = { onRowClick, selectionController, selectionEnabled };

    const handleSelectionChange = useCallback((entity: AdminRow<M>, selected: boolean) => {
        latest.current.selectionController?.toggleEntitySelection(entity, selected);
    }, []);

    /**
     * A card was clicked: a modifier click ticks it, any other opens it — what
     * the grid's own per-card handler does, for a `collection.card` contribution
     * that does not handle the modifier itself.
     */
    const handleCardClick = useCallback((entity: AdminRow<M>, event?: React.MouseEvent) => {
        const { onRowClick, selectionController, selectionEnabled } = latest.current;
        if (event && (event.metaKey || event.ctrlKey) && selectionEnabled) {
            event.preventDefault();
            selectionController?.toggleEntitySelection(entity, !selectionController.isEntitySelected(entity));
            return;
        }
        onRowClick?.(entity);
    }, []);

    // Built from the rows on screen rather than from a list of the selected:
    // in query mode there is no such list, and this Set only ever describes
    // which visible rows draw a ticked checkbox.
    const selectedIds = useMemo(
        () => new Set<string | number>(data.filter(e => selectionController?.isEntitySelected(e)).map(e => e.id)),
        [data, selectionController]
    );
    const highlightedIds = useMemo(() => new Set(highlightedRows?.map(e => e.id)), [highlightedRows]);

    const handleRowSelectionChange = useCallback((entity: AdminRow<M>, selected: boolean) => {
        handleSelectionChange(entity, selected);
    }, [handleSelectionChange]);

    return (
        <CardView<AdminRow<M>>
            data={sparseData ?? data}
            onRowsRendered={onRowsRendered}
            dataLoading={dataLoading}
            noMoreToLoad={noMoreToLoad}
            dataLoadingError={dataLoadingError}
            itemCount={itemCount}
            setItemCount={setItemCount}
            pageSize={pageSize}
            paginationEnabled={paginationEnabled}
            onItemClick={handleEntityClick}
            selectedIds={selectedIds}
            highlightedIds={highlightedIds}
            selectionEnabled={selectionEnabled}
            onSelectionChange={handleRowSelectionChange}
            onScroll={onScroll}
            initialScroll={initialScroll}
            size={size}
            emptyComponent={emptyComponent}
            renderCard={useCallback((entity, { selected, highlighted }) => (
                <MemoisedCard
                    key={`${entity.path}_${entity.id}`}
                    adminRow={entity}
                    collection={collection}
                    searchString={tableController.searchString}
                    onClick={handleCardClick}
                    selected={selected}
                    highlighted={highlighted}
                    onSelectionChange={handleRowSelectionChange}
                    selectionEnabled={selectionEnabled}
                    size={size}
                    renderActions={renderActions}
                />
            ), [collection, selectionEnabled, size, handleRowSelectionChange, handleCardClick, MemoisedCard, tableController.searchString, renderActions])}
        />
    );
}

/**
 * Every prop by reference, except the row: a realtime frame decodes into new
 * row objects whether or not anything in them changed, so the row is compared
 * by value — the same row (id and path) with equal values draws the same card.
 */
function areCardPropsEqual<M extends Record<string, unknown>>(
    a: RowCardBindingProps<M>,
    b: RowCardBindingProps<M>
): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof RowCardBindingProps<M>>;
    for (const key of keys) {
        if (key === "adminRow") continue;
        if (a[key] !== b[key]) return false;
    }
    return a.adminRow === b.adminRow || (
        a.adminRow.id === b.adminRow.id &&
        a.adminRow.path === b.adminRow.path &&
        equal(a.adminRow.values, b.adminRow.values)
    );
}
