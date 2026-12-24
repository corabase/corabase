import { useCallback, useMemo, useRef } from "react";
import { setIn } from "@corabase/forms";
import { CorabaseContext, AnalyticsController, AdminCollection, CorabaseData, AdminRow } from "@corabase/cms-types";
import { saveRowWithCallbacks, SaveRowWithCallbacksProps, useSnackbarController, useTranslation } from "@corabase/app";
import { BoardItem } from "@corabase/ui";
import { BoardDataController } from "../useBoardDataController";
import { trackUnsavedWrite } from "../../../util/unsaved_writes";
import { generateKeyBetween } from "fractional-indexing";

/**
 * The digits a board order key is built from: base36, lower case only.
 *
 * The library's default alphabet is base62, and its keys only sort correctly
 * under byte ordering. The column is sorted by the *database*, and Postgres'
 * default collation is not byte ordering — under `en_US.UTF-8`, `"aa"` sorts
 * before `"aC"`, so as soon as a board had been dragged around enough to reach
 * the upper-case digits its order stopped matching the keys. One case has no
 * such ambiguity: digits before letters is true of every collation in use.
 *
 * A key written with the old alphabet no longer validates, which is what makes
 * the board offer to initialise the column — one click, and the order is
 * rewritten in a form the database can sort.
 */
export const ORDER_KEY_DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Whether a stored order value is a key `fractional-indexing` can interpolate
 * against.
 *
 * Anything else — a plain `"12"` from a seed or a migration, an empty string —
 * makes `generateKeyBetween` throw, and the fallback below then hands out the
 * same first key to every card, so each drag lands at the bottom of the column
 * on top of the last one that did. Asking the library itself is the only
 * definition of "valid" worth trusting.
 */
export function isValidOrderKey(value: unknown): value is string {
    if (typeof value !== "string" || value.length === 0) return false;
    try {
        generateKeyBetween(value, null, ORDER_KEY_DIGITS);
        return true;
    } catch {
        return false;
    }
}

export interface UseKanbanDragAndDropParams<M extends Record<string, unknown>> {
    collection: AdminCollection<M>;
    fullPath: string;
    columnProperty: string;
    orderProperty?: string;
    dataClient: CorabaseData;
    context: CorabaseContext;
    boardDataController: BoardDataController<M>;
    analyticsController: AnalyticsController;
    /**
     * Called when a card is dropped at a new place in its own column on a
     * board with no `orderProperty`: the position cannot be stored, and the
     * board says why only then. A move to another column is saved either way.
     */
    onOrderNotKept?: () => void;
}

export function useKanbanDragAndDrop<M extends Record<string, unknown>>({
    collection,
    fullPath,
    columnProperty,
    orderProperty,
    dataClient,
    context,
    boardDataController,
    analyticsController,
    onOrderNotKept
}: UseKanbanDragAndDropParams<M>) {

    const snackbarController = useSnackbarController();
    const { t } = useTranslation();

    /** The last move of each card that has not been stored, and whether a column is among what is not. */
    const moves = useRef(new Map<string, { stored: Promise<void>; column: boolean }>());

    // Handle item reorder and column changes.
    // Uses string-based fractional indexing via `generateKeyBetween`
    // to compute a single new sort key for the moved item.
    // Only one DB write per drag — the moved item gets its new key.
    const handleItemsReorder = useCallback(async (
        items: BoardItem<AdminRow<M>>[],
        moveInfo?: { itemId: string; sourceColumn: string; targetColumn: string; }
    ) => {
        const entity = items.find(item => item.id === moveInfo?.itemId)?.data;
        if (!entity || !moveInfo) return;

        analyticsController.onAnalyticsEvent?.("kanban_card_moved", {
            path: fullPath,
            entityId: entity.id,
            sourceColumn: moveInfo.sourceColumn,
            targetColumn: moveInfo.targetColumn
        });

        const isColumnChange = moveInfo.sourceColumn !== moveInfo.targetColumn;

        // A move within the column on a board with nowhere to store the
        // position: nothing to save, and the order goes back on the next read.
        if (!orderProperty && !isColumnChange) {
            onOrderNotKept?.();
            return;
        }

        // Build updated values
        let updatedValues: Record<string, unknown> = {};

        // Calculate new order key using string fractional indexing
        if (orderProperty) {
            // Get items in the target column in their new visual order
            // 'items' passed from Board.tsx is exactly the array of items in the target column
            const targetColumnItems = items;

            const movedIndex = targetColumnItems.findIndex(item => item.id === moveInfo.itemId);

            // The order keys of the neighbours. A neighbour whose key is not a
            // valid one counts as no neighbour at all: interpolating against it
            // throws, and the whole move then falls back to a key that ignores
            // where the card was actually dropped.
            const keyAt = (index: number): string | null => {
                const value = targetColumnItems[index]?.data.values?.[orderProperty];
                return isValidOrderKey(value) ? value : null;
            };
            const prevKey = movedIndex > 0 ? keyAt(movedIndex - 1) : null;
            const nextKey = movedIndex < targetColumnItems.length - 1 ? keyAt(movedIndex + 1) : null;

            try {
                const a = prevKey;
                let b = nextKey;
                // Two people who drop at one place at once give both cards one
                // key. Nothing goes between those two: the card goes after
                // them, before the next one, and not to the end of the column.
                for (let index = movedIndex + 2; a !== null && b !== null && a >= b; index++) {
                    b = index < targetColumnItems.length ? keyAt(index) : null;
                }
                const newKey = generateKeyBetween(a, b, ORDER_KEY_DIGITS);
                updatedValues = setIn(updatedValues, orderProperty, newKey) as Record<string, unknown>;
            } catch (e) {
                // Fallback: if keys are somehow invalid, generate from scratch
                console.warn("fractional-indexing error, falling back:", e);
                const newKey = generateKeyBetween(null, null, ORDER_KEY_DIGITS);
                updatedValues = setIn(updatedValues, orderProperty, newKey) as Record<string, unknown>;
            }
        }

        // Update column if it changed, or is still being stored: refused, that
        // move would leave this one in the column the card came from.
        const key = `${entity.path}/${entity.id}`;
        const before = moves.current.get(key);
        const writesColumn = isColumnChange || Boolean(before?.column);
        if (writesColumn) {
            updatedValues = setIn(updatedValues, columnProperty, moveInfo.targetColumn) as Record<string, unknown>;
        }

        // Apply optimistic UI update to boardDataController's internal state
        // This ensures the backend state matches the dragged UI state instantly
        // and prevents the Board component from reverting the dragged item
        if (boardDataController.moveItemOptimistically) {
            const targetIndex = items.findIndex(item => item.id === moveInfo.itemId);
            boardDataController.moveItemOptimistically(
                moveInfo.itemId,
                moveInfo.sourceColumn,
                moveInfo.targetColumn,
                updatedValues,
                targetIndex !== -1 ? targetIndex : undefined
            );
        }

        const saveProps: SaveRowWithCallbacksProps<Record<string, unknown>> = {
            path: entity.path,
            entityId: entity.id,
            values: updatedValues as M,
            previousValues: entity.values,
            collection,
            status: "existing"
        };

        // `saveRowWithCallbacks` reports a failure to `afterSaveError` and
        // then rethrows it, so it is handled once, here. The card was moved
        // before the save: refreshing drops that optimistic move and paints
        // the column the database still has it in, and the snackbar says why
        // it went back.
        // Moved again before that, a card's moves are stored in the order they
        // were made: two at once could land in the other.
        const stored = (before?.stored ?? Promise.resolve())
            .catch(() => undefined)
            .then(async () => {
                await saveRowWithCallbacks({
                    ...saveProps,
                    collection,
                    data: dataClient,
                    context
                });
            });
        const move = { stored, column: writesColumn };
        moves.current.set(key, move);
        const answered = trackUnsavedWrite();
        const isLast = () => moves.current.get(key) === move;
        try {
            await stored;
            if (isLast()) boardDataController.settleMove?.(moveInfo.itemId);
        } catch (e) {
            console.error("Failed to save entity after reorder:", e);
            snackbarController.open({
                type: "error",
                title: t("error_saving_entity"),
                message: e instanceof Error ? e.message : String(e)
            });
            // Moved again since, it is on its way to where it is shown.
            if (isLast()) boardDataController.refreshAll();
        } finally {
            answered();
            if (isLast()) moves.current.delete(key);
        }
    }, [collection, columnProperty, orderProperty, context, dataClient, boardDataController, analyticsController, fullPath, snackbarController, t, onOrderNotKept]);

    return useMemo(() => ({ handleItemsReorder }), [handleItemsReorder]);
}
