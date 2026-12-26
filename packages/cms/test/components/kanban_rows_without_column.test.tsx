/**
 * @jest-environment jsdom
 *
 * A row with nothing in the board's column is in none of its columns, and the
 * board said nothing of it: a table of 30 rows showed 27 cards.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react";
import type { AdminCollection, AdminTableController } from "@corabase/cms-types";

type Task = { name: string; status: string | null };
type CountParams = { where?: Record<string, unknown>; searchString?: string } | undefined;

let without = 0;
const count = jest.fn(async (_params: CountParams) => without);

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useTranslation: () => ({ t: (key: string, values?: { field?: string; count?: number }) => values ? `${key} ${values.field} ${values.count}` : key }),
        useData: () => ({ table: () => ({ count, find: async () => ({ data: [] }) }) }),
        useCorabaseContext: () => ({}),
        useAnalyticsController: () => ({}),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {} }),
        useSnackbarController: () => ({ open: () => undefined, close: () => undefined }),
        useSlot: () => []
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
    useBoardDataController: () => ({ columnData: {}, loading: false })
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
        status: { type: "string", name: "Status", enum: [{ id: "todo", label: "To do" }] }
    }
};

const board = (controller: Partial<AdminTableController<Task>> = {}) => act(async () => {
    render(<CollectionBoardViewBinding<Task>
        collection={collection}
        tableController={controller as AdminTableController<Task>}
        fullPath={"tasks"}
        columnProperty={"status"}/>);
});
const notice = () => screen.queryByText(/kanban_rows_without_column/)?.textContent;

beforeEach(() => {
    count.mockClear();
    without = 3;
});

describe("rows without a value in the board's column", () => {
    it("are counted among the rows asked for, and mentioned", async () => {
        await board({ filterValues: { name: ["==", "Write"] }, searchString: "wr" });
        expect(notice()).toBe("kanban_rows_without_column Status 3");
        expect(count).toHaveBeenCalledWith({ where: { name: ["==", "Write"], status: ["==", null] }, searchString: "wr" });
    });

    it("are not mentioned where there are none", async () => {
        without = 0;
        await board();
        expect(notice()).toBeUndefined();
    });

    it("are not what a filter on the column asks for", async () => {
        await board({ filterValues: { status: ["==", "todo"] } });
        expect(notice()).toBeUndefined();
        expect(count).not.toHaveBeenCalled();
    });
});
