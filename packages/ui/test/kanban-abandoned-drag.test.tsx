/**
 * @jest-environment jsdom
 *
 * A drag moves its card between columns while the pointer is down. One that
 * ends without a drop puts it back.
 */
import React from "react";
import { act, render } from "@testing-library/react";
import type { DndContextProps, DragOverEvent, DragStartEvent } from "@dnd-kit/core";
import type * as DndKit from "@dnd-kit/core";

let board: DndContextProps = {};
jest.mock("@dnd-kit/core", () => ({
    ...jest.requireActual<typeof DndKit>("@dnd-kit/core"),
    DndContext: (props: DndContextProps) => {
        board = props;
        return <>{props.children}</>;
    },
    DragOverlay: () => null
}));

import { KanbanView } from "../src/views/KanbanView";
import type { BoardItem } from "../src/views/Kanban/board_types";

type Task = { status: string };
const tasks: BoardItem<Task>[] = [{ id: "card-1", data: { status: "todo" } }];
const columns = ["todo", "done"];
const statusOf = (item: BoardItem<Task>) => item.data.status;
const Card = ({ item }: { item: BoardItem<Task> }) => <span>{item.id}</span>;

const rect = { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
const active: DragStartEvent["active"] = {
    id: "card-1", data: { current: { type: "ITEM" } }, rect: { current: { initial: null, translated: null } }
};
const overDone: DragOverEvent["over"] = { id: "done", data: { current: { type: "ITEM-LIST" } }, rect, disabled: false };
const event = (over: DragOverEvent["over"]): DragOverEvent => ({
    active, over, activatorEvent: new Event("pointerdown"), collisions: null, delta: { x: 0, y: 0 }
});

/** The column the card is in, by where it stands between the two titles. */
const columnOfCard = () => {
    const text = document.body.textContent ?? "";
    return text.indexOf("card-1") > text.indexOf("Done") ? "done" : "todo";
};

class NoObserver {
    observe() { /* nothing to see */ }
    unobserve() { /* nothing to see */ }
    disconnect() { /* nothing to see */ }
}

describe("a card dragged over another column", () => {
    const onItemsReorder = jest.fn();
    beforeAll(() => {
        Object.defineProperty(window, "IntersectionObserver", { configurable: true, value: NoObserver });
        Object.defineProperty(window, "ResizeObserver", { configurable: true, value: NoObserver });
    });
    beforeEach(() => {
        onItemsReorder.mockClear();
        render(<KanbanView<Task, string> columns={columns} columnLabels={{ todo: "To do", done: "Done" }} data={tasks}
            assignColumn={statusOf} ItemComponent={Card} onItemsReorder={onItemsReorder}/>);
        act(() => board.onDragStart?.({ active, activatorEvent: new Event("pointerdown") }));
        act(() => board.onDragOver?.(event(overDone)));
        expect(columnOfCard()).toBe("done");
    });

    it("goes back when the drag is cancelled", () => {
        act(() => board.onDragCancel?.(event(overDone)));
        expect(columnOfCard()).toBe("todo");
        expect(onItemsReorder).not.toHaveBeenCalled();
    });

    it("goes back when it is let go outside the board", () => {
        act(() => board.onDragEnd?.(event(null)));
        expect(columnOfCard()).toBe("todo");
        expect(onItemsReorder).not.toHaveBeenCalled();
    });

    it("stays where it is dropped while the board's owner saves it", () => {
        act(() => board.onDragEnd?.(event(overDone)));
        expect(columnOfCard()).toBe("done");
        expect(onItemsReorder).toHaveBeenCalledTimes(1);
    });
});

describe("cards that arrive while a column is dragged", () => {
    const column = (id: string) => ({ id, data: { current: { type: "COLUMN" } } });
    const activeColumn: DragStartEvent["active"] = { ...active, ...column("todo") };
    const over = (id: string): DragOverEvent["over"] => ({ ...column(id), rect, disabled: false });

    it.each([
        ["on another", over("done")],
        ["on itself", over("todo")],
        ["outside the board", null]
    ])("are shown once it is let go %s", (_where, target) => {
        const view = (data: BoardItem<Task>[]) => <KanbanView<Task, string> columns={columns} data={data}
            assignColumn={statusOf} ItemComponent={Card} allowColumnReorder={true}/>;
        const { rerender } = render(view(tasks));
        act(() => board.onDragStart?.({ active: activeColumn, activatorEvent: new Event("pointerdown") }));
        rerender(view([...tasks, { id: "card-2", data: { status: "done" } }]));
        act(() => board.onDragEnd?.({ ...event(target), active: activeColumn }));
        expect(document.body.textContent).toContain("card-2");
    });
});
