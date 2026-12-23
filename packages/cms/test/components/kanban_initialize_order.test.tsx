/**
 * @jest-environment jsdom
 *
 * Initializing a board's order gives each card without a key a place of its
 * own after the ordered ones, and says so when a save is refused.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminRow, AdminTableController } from "@corabase/cms-types";
import type * as App from "@corabase/app";
import type * as Ui from "@corabase/ui";

type Task = { name: string; status: string; order?: string };
const card = (id: string, order?: string): AdminRow<Task> => ({ id, path: "tasks", values: { name: `card ${id}`, status: "todo", order } });
/** Two cards share the board with no usable key, one of them a value that is not a key. */
const cards = [card("1", "i0"), card("2"), card("3", "i1"), card("4", "12")];

const save = jest.fn<(props: { entityId: string, values: Task }) => Promise<void>>();
const snackbarOpen = jest.fn();
const refreshAll = jest.fn();

jest.mock("@corabase/app", () => {
    const data = { table: () => ({ count: async () => 0, find: async () => ({ data: cards }) }) };
    return {
        ...jest.requireActual<typeof App>("@corabase/app"),
        useTranslation: () => ({ t: (key: string) => key }),
        useData: () => data,
        useCorabaseContext: () => ({}),
        useAnalyticsController: () => ({}),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {} }),
        useSnackbarController: () => ({ open: snackbarOpen, close: () => undefined }),
        useSlot: () => [],
        saveRowWithCallbacks: save
    };
});
jest.mock("../../src/hooks/useSidePanel", () => ({ useSidePanel: () => ({ open: () => undefined }) }));
jest.mock("../../src/components/CollectionViewBinding/useBoardDataController", () => ({
    useBoardDataController: () => ({
        columnData: { todo: { entities: cards, loading: false, hasMore: false, totalCount: cards.length } },
        loadMoreColumn: () => undefined,
        refreshColumn: () => undefined,
        refreshAll,
        moveItemOptimistically: () => undefined,
        decrementColumnCounts: () => undefined,
        loading: false
    })
}));
jest.mock("@corabase/ui", () => ({ ...jest.requireActual<typeof Ui>("@corabase/ui"), KanbanView: () => null }));

import { CollectionBoardViewBinding } from "../../src/components/CollectionViewBinding/CollectionBoardViewBinding";

const collection: AdminCollection<Task> = {
    slug: "tasks",
    name: "Tasks",
    properties: {
        name: { type: "string", name: "Name" },
        status: { type: "string", name: "Status", enum: [{ id: "todo", label: "To do" }] },
        order: { type: "string", name: "Order" }
    },
    orderProperty: "order"
};
const tableController: AdminTableController<Task> = { data: [], dataLoading: false, noMoreToLoad: true };

async function initialize() {
    render(<CollectionBoardViewBinding<Task> collection={collection} tableController={tableController}
        fullPath={"tasks"} columnProperty={"status"}/>);
    await act(async () => { fireEvent.click(screen.getByText("initialize")); });
    const buttons = screen.getAllByText("initialize");
    await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
}

describe("initializing a board's order", () => {

    beforeEach(() => {
        save.mockReset().mockResolvedValue(undefined);
        snackbarOpen.mockClear();
        refreshAll.mockClear();
    });

    it("puts the cards without a key after the ordered ones, each on its own", async () => {
        await initialize();
        expect(save.mock.calls.map(([props]) => props.entityId)).toEqual(["2", "4"]);
        const [second, fourth] = save.mock.calls.map(([props]) => props.values.order ?? "");
        expect(second > "i1").toBe(true);
        expect(fourth > second).toBe(true);
    });

    // Sent whole, the row undid a colleague's edit and rounded what the panel
    // cannot hold, and a table with a read-only column refused it.
    it("writes the order and no other column", async () => {
        await initialize();
        expect(save.mock.calls.map(([props]) => Object.keys(props.values))).toEqual([["order"], ["order"]]);
    });

    it("says why it failed, and reads the board again once every save settled", async () => {
        const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
        let finishFourth: () => void = () => undefined;
        save.mockImplementation(({ entityId }) => entityId === "2"
            ? Promise.reject(new Error("permission denied for table tasks"))
            : new Promise(resolve => { finishFourth = resolve; }));
        await initialize();
        expect(refreshAll).not.toHaveBeenCalled();

        await act(async () => finishFourth());
        expect(snackbarOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "error", message: "permission denied for table tasks" }));
        expect(refreshAll).toHaveBeenCalledTimes(1);
        consoleError.mockRestore();
    });
});
