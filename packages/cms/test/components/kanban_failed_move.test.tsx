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
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";
import type { AdminCollection, AnalyticsController, CorabaseContext, AdminRow } from "@corabase/cms-types";
import type { BoardItem } from "@corabase/ui";
import type { BoardDataController } from "../../src/components/CollectionViewBinding/useBoardDataController";

const snackbarOpen = jest.fn();

/** The moves sent, each with what answers it; empty while every move is refused at once. */
const mockSent: { values: unknown; land: () => void }[] = [];
const mockServer = { answersLate: false };

jest.mock("@corabase/app", () => ({
    saveRowWithCallbacks: async ({ values, afterSaveError }: { values: unknown; afterSaveError?: (e: Error) => void }) => {
        if (mockServer.answersLate) {
            await new Promise<void>(resolve => mockSent.push({ values, land: resolve }));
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

    // Sent at once, a slow first move could be stored after the second: the
    // board showed the card in one column and the database had it in the other.
    it("stores the moves in the order they were made", async () => {
        mockServer.answersLate = true;
        const boardDataController = {
            columnData: {},
            loadMoreColumn: () => undefined,
            refreshColumn: () => undefined,
            refreshAll: () => undefined,
            moveItemOptimistically: () => undefined,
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
        const move = (id: string, sourceColumn: string, targetColumn: string) => act(async () => {
            void result.current.handleItemsReorder([{ id, data: { ...card, id } }], { itemId: id, sourceColumn, targetColumn });
        });

        await move("1", "todo", "doing");
        await move("1", "doing", "done");
        await move("2", "todo", "doing");
        // Another card waits for nobody.
        expect(mockSent.map(sent => sent.values)).toEqual([{ status: "doing" }, { status: "doing" }]);
        await act(async () => { mockSent[0].land(); });
        expect(mockSent[2].values).toEqual({ status: "done" });
        await act(async () => { mockSent.forEach(sent => sent.land()); });
        mockServer.answersLate = false;
    });
});
