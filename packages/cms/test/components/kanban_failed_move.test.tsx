/**
 * @jest-environment jsdom
 *
 * A drag whose save is refused says so, and puts the card back.
 *
 * The move is shown optimistically before the save; when the save failed the
 * failure only reached the console. The board was asked to refresh from two
 * places — the save's error callback and the `catch` after it, since
 * `saveRowWithCallbacks` calls the callback *and* rethrows — and nothing on
 * screen explained why the card then jumped back.
 */
import { afterEach, describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";
import type { AdminCollection, AnalyticsController, CorabaseContext, AdminRow } from "@corabase/cms-types";
import type { BoardItem } from "@corabase/ui";
import type { BoardDataController } from "../../src/components/CollectionViewBinding/useBoardDataController";

const snackbarOpen = jest.fn();

/** The moves sent, each with what answers it; empty while every move is refused at once. */
const mockSent: { values: unknown; land: () => void; refuse: (e: Error) => void }[] = [];
const mockServer = { answersLate: false };

jest.mock("@corabase/app", () => ({
    saveRowWithCallbacks: async ({ values, afterSaveError }: { values: unknown; afterSaveError?: (e: Error) => void }) => {
        if (mockServer.answersLate) {
            await new Promise<void>((resolve, reject) => mockSent.push({ values, land: resolve, refuse: reject }));
            return;
        }
        const error = new Error("permission denied for table tasks");
        afterSaveError?.(error);
        throw error;
    },
    useSnackbarController: () => ({ open: snackbarOpen, close: () => undefined }),
    useTranslation: () => ({ t: (key: string) => key })
}));

import { useKanbanDragAndDrop } from "../../src/components/CollectionViewBinding/hooks/useKanbanDragAndDrop";
import { fakeCorabaseContext, fakeCorabaseData } from "../helpers/fakes";

type Task = { status: string };

const collection: AdminCollection<Task> = { slug: "tasks", name: "Tasks", properties: {} };

const card: AdminRow<Task> = { id: "1", path: "tasks", values: { status: "todo" } };

describe("useKanbanDragAndDrop — a refused move", () => {

    beforeEach(() => {
        snackbarOpen.mockReset();
    });

    it("refreshes the board once and tells the user", async () => {
        const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const refreshAll = jest.fn();
        const moveItemOptimistically = jest.fn();
        const boardDataController = {
            columnData: {},
            loadMoreColumn: () => undefined,
            refreshColumn: () => undefined,
            refreshAll,
            moveItemOptimistically,
            decrementColumnCounts: () => undefined,
            loading: false
        } satisfies BoardDataController<Task>;

        const { result } = renderHook(() => useKanbanDragAndDrop<Task>({
            collection,
            fullPath: "tasks",
            columnProperty: "status",
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext(),
            boardDataController,
            analyticsController: {}
        }));

        const items: BoardItem<AdminRow<Task>>[] = [{ id: "1", data: card }];
        await act(async () => {
            await result.current.handleItemsReorder(items, { itemId: "1", sourceColumn: "todo", targetColumn: "done" });
        });

        expect(moveItemOptimistically).toHaveBeenCalledTimes(1);
        expect(refreshAll).toHaveBeenCalledTimes(1);
        expect(snackbarOpen).toHaveBeenCalledTimes(1);
        expect(snackbarOpen.mock.calls[0][0]).toMatchObject({
            type: "error",
            message: "permission denied for table tasks"
        });
        consoleError.mockRestore();
    });
});

describe("useKanbanDragAndDrop — a card moved twice", () => {

    const refreshAll = jest.fn();
    const settleMove = jest.fn();
    function dragging(orderProperty?: string) {
        const boardDataController = {
            columnData: {},
            loadMoreColumn: () => undefined,
            refreshColumn: () => undefined,
            refreshAll,
            moveItemOptimistically: () => undefined,
            settleMove,
            decrementColumnCounts: () => undefined,
            loading: false
        } satisfies BoardDataController<Task>;
        const { result } = renderHook(() => useKanbanDragAndDrop<Task>({
            collection,
            fullPath: "tasks",
            columnProperty: "status",
            orderProperty,
            dataClient: fakeCorabaseData(),
            context: fakeCorabaseContext(),
            boardDataController,
            analyticsController: {}
        }));
        return (id: string, sourceColumn: string, targetColumn: string, items: BoardItem<AdminRow<Task>>[] = [{ id, data: { ...card, id } }]) => act(async () => {
            void result.current.handleItemsReorder(items, { itemId: id, sourceColumn, targetColumn });
        });
    }

    beforeEach(() => {
        mockServer.answersLate = true;
        mockSent.length = 0;
        [refreshAll, settleMove, snackbarOpen].forEach(mock => mock.mockReset());
    });
    afterEach(() => { mockServer.answersLate = false; });

    // Sent at once, a slow first move could be stored after the second: the
    // board showed the card in one column and the database had it in the other.
    it("stores the moves in the order they were made", async () => {
        const move = dragging();
        await move("1", "todo", "doing");
        await move("1", "doing", "done");
        await move("2", "todo", "doing");
        // Another card waits for nobody.
        expect(mockSent.map(sent => sent.values)).toEqual([{ status: "doing" }, { status: "doing" }]);
        await act(async () => { mockSent[0].land(); });
        expect(mockSent[2].values).toEqual({ status: "done" });
        // Closing the page now would lose the second move.
        expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
        // Its first move is stored, and it is not there any more.
        expect(settleMove).not.toHaveBeenCalled();
        await act(async () => { mockSent[2].land(); });
        expect(settleMove.mock.calls).toEqual([["1"]]);
    });

    // The refused move put the card back on the screen while the second one
    // was on its way, and one that only changed the place in the new column
    // stored that place in the old one.
    it("stores the last move whole when the one before it is refused", async () => {
        const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const move = dragging("order");
        await move("1", "todo", "doing");
        await move("1", "doing", "doing");
        await act(async () => { mockSent[0].refuse(new Error("no")); });
        expect(snackbarOpen).toHaveBeenCalledTimes(1);
        expect(refreshAll).not.toHaveBeenCalled();
        expect(mockSent[1].values).toMatchObject({ status: "doing" });
        await act(async () => { mockSent[1].land(); });
        consoleError.mockRestore();
    });

    it("puts a card dropped between two with one key after both, not at the end", async () => {
        const at = (id: string, order: string): BoardItem<AdminRow<Task>> => ({ id, data: { ...card, id, values: { status: "todo", order } as Task } });
        const move = dragging("order");
        await move("9", "todo", "todo", [at("1", "i1"), at("9", "i5"), at("2", "i1"), at("3", "i2"), at("4", "i3")]);
        const { order } = mockSent[0].values as { order: string };
        expect(["i1", order, "i2"]).toEqual(["i1", order, "i2"].sort());
        expect(order).not.toMatch(/^i[12]$/);
    });
});
