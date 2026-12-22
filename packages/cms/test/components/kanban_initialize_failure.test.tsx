/**
 * @jest-environment jsdom
 *
 * "Initialize" on a board where one card may not be written says so.
 *
 * The first refused save left the dialog open and unchanged with the reason
 * only in the console, however often it was clicked, while the other cards had
 * been given their keys.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, Entity, EntityTableController } from "@corabase/cms-types";

type Task = { name: string; status: string; order?: string };

const snackbarOpen = jest.fn();
const refreshAll = jest.fn();
const saved: (string | number)[] = [];

const cards: Entity<Task>[] = ["1", "2", "3"].map(id => ({ id, path: "tasks", values: { name: id, status: "todo" } }));

const accessor = {
    count: async (query?: { where?: unknown }) => (query?.where ? 0 : cards.length),
    find: async () => ({ data: cards })
};
const data = { table: () => accessor };

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useTranslation: () => ({ t: (key: string) => key }),
        useData: () => data,
        useCorabaseContext: () => ({}),
        useAnalyticsController: () => ({}),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {} }),
        useSnackbarController: () => ({ open: snackbarOpen, close: () => undefined }),
        useSlot: () => [],
        saveEntityWithCallbacks: async ({ entityId }: { entityId: string }) => {
            if (entityId === "2") throw new Error("You may not change this row.");
            saved.push(entityId);
        }
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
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
jest.mock("@corabase/ui", () => ({
    ...(jest.requireActual("@corabase/ui") as Record<string, unknown>),
    KanbanView: () => null
}));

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

describe("initializing a board's order", () => {
    it("keeps what was written, closes the dialog and gives the reason one card was refused", async () => {
        const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
        render(<CollectionBoardViewBinding<Task>
            collection={collection}
            tableController={{} as EntityTableController<Task>}
            fullPath={"tasks"}
            columnProperty={"status"}/>);

        fireEvent.click(await screen.findByText("initialize"));
        const buttons = await screen.findAllByText("initialize");
        await act(async () => {
            fireEvent.click(buttons[buttons.length - 1]);
        });

        await waitFor(() => expect(snackbarOpen).toHaveBeenCalledTimes(1));
        expect(snackbarOpen.mock.calls[0][0]).toMatchObject({ type: "error", message: "You may not change this row." });
        expect(saved).toEqual(["1", "3"]);
        expect(refreshAll).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByText("initialize_kanban_order_desc")).toBeNull());
        consoleError.mockRestore();
    });
});
