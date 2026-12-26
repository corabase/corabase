/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { DateProperty, NumberProperty, SelectedCellProps, StringProperty, AdminRow } from "@corabase/cms-types";
import type { DataCollectionTableController, OnCellValueChangeParams } from "@corabase/app";

/**
 * What is typed in a cell survives the answers to what was typed before it.
 *
 * A cell saves when the typing pauses, and the row comes back with what it
 * saved. When that took about a second the next words had been typed, and saved
 * too: the cell took the older text for a change of the record and put it back.
 *
 * A change that is somebody else's does not go unsaid: the edit stays, as it
 * does in the record's form, and the cell says the value was updated elsewhere.
 */

const toasts: { title?: string; message: React.ReactNode }[] = [];

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useSnackbarController: () => ({ open: (toast: (typeof toasts)[number]) => toasts.push(toast), close: () => undefined }),
        useTranslation: () => ({ t: (key: string) => key })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
jest.mock("../../src/form", () => ({ PropertyFieldBinding: () => null, zodToFormErrors: () => ({}) }));

import { PropertyTableCell } from "../../src/components/CollectionTableBinding/PropertyTableCell";
import { SelectableTableContext } from "../../src/components/SelectableTable/SelectableTableContext";

const text: StringProperty = { type: "string", name: "Title" };
const number: NumberProperty = { type: "number", name: "Price" };
const date: DateProperty = { type: "date", name: "Made", mode: "date", columnType: "date" };
const time: DateProperty = { type: "date", name: "Seen", mode: "date_time", columnType: "timestamp" };
const lower: StringProperty = { type: "string", name: "Code", validation: { lowercase: true, trim: true } };

/** Whether closing the page asks first. */
const asksBeforeClosing = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

/** Lets the timers up to `ms` and the promises they start run. */
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

const unanswered: (() => void)[] = [];

beforeEach(() => {
    jest.useFakeTimers();
    toasts.length = 0;
});
afterEach(async () => {
    // What a test left unanswered would keep the page of the next one open.
    await act(async () => { unanswered.splice(0).forEach(land => land()); });
    await wait(0);
    jest.useRealTimers();
});

function setup(property: StringProperty | NumberProperty | DateProperty, initial: unknown) {
    let selected: SelectedCellProps | undefined;
    const listeners = new Set<() => void>();
    const store = {
        getEntity: () => selected,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        select: (cell?: SelectedCellProps) => {
            selected = cell;
            listeners.forEach((listener) => listener());
        }
    };
    const sent: unknown[] = [];
    const answers: { land: (stored?: unknown) => void; refuse: () => void }[] = [];
    const controller: DataCollectionTableController<Record<string, unknown>> = {
        selectionStore: store,
        select: store.select,
        size: "m",
        onValueChange: ({ value, onValueUpdated, setError }: OnCellValueChangeParams<unknown, AdminRow<Record<string, unknown>>>) => {
            sent.push(value);
            return new Promise<void>((resolve, reject) => {
                unanswered.push(resolve);
                answers.push({
                    land: (stored = value) => {
                        onValueUpdated(stored);
                        resolve();
                    },
                    refuse: () => {
                        setError(new Error("refused"));
                        reject(new Error("refused"));
                    }
                });
            });
        }
    };
    const cell = (value: unknown) => <SelectableTableContext.Provider value={controller}>
        <PropertyTableCell propertyKey={"title"}
            columnIndex={0}
            align={"left"}
            value={value}
            readonly={false}
            property={property}
            height={40}
            width={200}
            adminRow={{ id: "1", path: "items", values: { title: value } }}
            path={"items"}
            disabled={false}/>
    </SelectableTableContext.Provider>;
    const view = render(cell(initial));
    const enter = () => act(() => store.select({
        propertyKey: "title",
        entityPath: "items",
        id: "1",
        cellRect: new DOMRect(0, 0, 200, 40),
        width: 200,
        height: 40
    }));
    enter();
    const editor = () => view.container.querySelector<HTMLInputElement | HTMLTextAreaElement>("textarea, input")!;
    return {
        sent,
        editor,
        enter,
        /** Escape, as the table takes it: the editor first, then the selection. */
        escape: () => act(() => {
            fireEvent.keyDown(editor(), { key: "Escape" });
            store.select(undefined);
        }),
        /** Escape alone: whether the cell is left is the cell's doing. */
        pressEscape: () => act(() => { fireEvent.keyDown(editor(), { key: "Escape" }); }),
        isLeft: () => selected === undefined,
        /** The table stops drawing the row. */
        scrollAway: () => view.unmount(),
        shown: () => view.container.textContent,
        leave: () => act(() => store.select(undefined)),
        type: (typed: string) => fireEvent.input(editor(), { target: { value: editor().value + typed } }),
        set: (typed: string) => fireEvent.input(editor(), { target: { value: typed } }),
        /** The row, read again. */
        row: (value: unknown) => view.rerender(cell(value)),
        land: (index: number, stored?: unknown) => act(async () => { answers[index].land(stored); }),
        refuse: (index: number) => act(async () => { answers[index].refuse(); }),
        notice: () => screen.queryByRole("status")?.textContent,
        error: () => screen.queryByRole("alert")?.textContent
    };
}

describe("a table cell whose saves answer late", () => {

    it("keeps the words typed since", async () => {
        const cell = setup(text, "");
        cell.type("one ");
        await wait(450);
        cell.type("two ");
        await wait(450);
        cell.type("three");
        await cell.land(0);
        cell.row("one ");
        expect(cell.editor().value).toBe("one two three");
        await cell.land(1);
        cell.row("one two ");
        expect(cell.editor().value).toBe("one two three");
        expect(cell.notice()).toBeUndefined();
        await wait(450);
        expect(cell.sent).toEqual(["one ", "one two ", "one two three"]);
        cell.leave();
        expect(cell.shown()).toBe("one two three");
    });

    it("keeps the digits typed since", async () => {
        const cell = setup(number, 1);
        cell.type("2");
        await wait(450);
        cell.type("3");
        await wait(450);
        cell.type("4");
        await cell.land(0);
        cell.row(12);
        expect(cell.editor().value).toBe("1234");
        await wait(450);
        expect(cell.sent).toEqual([12, 123, 1234]);
    });

    it("keeps the date typed since", async () => {
        const cell = setup(date, new Date("2024-05-05"));
        fireEvent.focus(cell.editor());
        cell.set("2024-05-06");
        await wait(450);
        cell.set("2024-05-07");
        await wait(450);
        cell.set("2024-05-08");
        await cell.land(0);
        cell.row(new Date("2024-05-06"));
        expect(cell.editor().value).toBe("2024-05-08");
        await wait(450);
        expect(cell.sent).toEqual([6, 7, 8].map(day => new Date(`2024-05-0${day}`)));
    });

    it("saves at once what was typed when it is left", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.leave();
        await wait(0);
        expect(cell.sent).toEqual(["ab"]);
        await wait(450);
        expect(cell.sent).toEqual(["ab"]);
        expect(cell.shown()).toBe("ab");
    });
});

describe("a value somebody else changes", () => {

    it("shows in a cell nobody is typing in", async () => {
        const cell = setup(text, "a");
        cell.row("theirs");
        expect(cell.editor().value).toBe("theirs");
        expect(cell.notice()).toBeUndefined();
        cell.leave();
        await wait(450);
        expect(cell.shown()).toBe("theirs");
        expect(cell.sent).toEqual([]);
    });

    it("does not replace what is being typed, and is said until the cell is left", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.row("theirs");
        expect(cell.editor().value).toBe("ab");
        expect(cell.notice()).toBe("value_updated_elsewhere");
        await wait(450);
        expect(cell.sent).toEqual(["ab"]);
        await cell.land(0);
        cell.row("ab");
        expect(cell.notice()).toBe("value_updated_elsewhere");
        cell.leave();
        expect(cell.notice()).toBeUndefined();
        expect(cell.shown()).toBe("ab");
    });

    it("shows once the cell is left when what was typed was taken back", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.row("theirs");
        cell.set("a");
        await wait(450);
        cell.leave();
        await wait(450);
        expect(cell.sent).toEqual([]);
        expect(cell.shown()).toBe("theirs");
        expect(cell.notice()).toBeUndefined();
    });

    it("shows when it came after the cell's own save", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        cell.leave();
        cell.row("theirs");
        await cell.land(0);
        expect(cell.shown()).toBe("theirs");
    });
});

describe("a value the server changes as it stores it", () => {

    it("is not somebody else's, and shows once the cell is left", async () => {
        const cell = setup(text, "a");
        cell.type(" b ");
        await wait(450);
        cell.row("A B");
        await cell.land(0, "A B");
        expect(cell.notice()).toBeUndefined();
        expect(cell.editor().value).toBe("a b ");
        cell.leave();
        expect(cell.shown()).toBe("A B");
    });

    it("shows when it is what the row had", async () => {
        const cell = setup(text, "a");
        cell.type(" ");
        await wait(450);
        await cell.land(0, "a");
        cell.leave();
        await wait(0);
        expect(cell.shown()).toBe("a");
    });
});

describe("Escape", () => {

    it.each([
        ["text", text, "a", "b", "a"],
        ["number", number, 1, "2", "1"]
    ] as const)("drops what was typed: %s", async (_kind, property, before, typed, shown) => {
        const cell = setup(property, before);
        cell.type(typed);
        cell.escape();
        await wait(450);
        expect(cell.sent).toEqual([]);
        expect(cell.shown()).toBe(shown);
    });

    it("drops a date that was typed", async () => {
        const cell = setup(date, new Date(2024, 4, 5));
        fireEvent.focus(cell.editor());
        cell.set("2024-05-06");
        cell.escape();
        await wait(450);
        expect(cell.sent).toEqual([]);
    });

    it("writes back what was there when a pause has saved the typing", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        await cell.land(0);
        cell.row("ab");
        cell.type("c");
        cell.escape();
        await wait(450);
        expect(cell.sent).toEqual(["ab", "a"]);
        expect(cell.shown()).toBe("a");
        await cell.land(1);
        cell.row("a");
        expect(cell.shown()).toBe("a");
    });

    it("takes the value somebody else saved meanwhile", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.row("theirs");
        cell.escape();
        await wait(450);
        expect(cell.sent).toEqual([]);
        expect(cell.shown()).toBe("theirs");
    });
});

// Written back, it went through the column's rules: `  MiXed ` came back as
// `mixed`, and a time stored to the microsecond without its last three digits.
describe("a value Escape could not write back as it was", () => {

    it("is not saved over until the cell is left", async () => {
        const cell = setup(lower, "  MiXed ");
        cell.set("New");
        await wait(2000);
        expect(cell.sent).toEqual([]);
        cell.leave();
        await wait(0);
        expect(cell.sent).toEqual(["new"]);
    });

    it("stays as it was on Escape", async () => {
        const cell = setup(lower, "  MiXed ");
        cell.set("New");
        await wait(2000);
        cell.escape();
        await wait(450);
        expect(cell.sent).toEqual([]);
        expect(cell.shown()).toBe("  MiXed ");
    });

    it("is a time too, whose microseconds the page does not have", async () => {
        const cell = setup(time, new Date(2024, 4, 5, 10, 30));
        fireEvent.focus(cell.editor());
        cell.set("2024-05-06T11:00");
        await wait(2000);
        expect(cell.sent).toEqual([]);
        cell.leave();
        await wait(0);
        expect(cell.sent).toEqual([new Date(2024, 4, 6, 11, 0)]);
    });

    it("is saved over when the row scrolls out of the table", async () => {
        const cell = setup(lower, "  MiXed ");
        cell.set("New");
        await wait(2000);
        cell.scrollAway();
        await wait(0);
        expect(cell.sent).toEqual(["new"]);
    });

    it("does not replace what is held with somebody else's, unsaid", async () => {
        const cell = setup(lower, "  MiXed ");
        cell.set("New");
        await wait(2000);
        cell.row("theirs");
        expect(cell.editor().value).toBe("New");
        cell.leave();
        await wait(0);
        expect(cell.sent).toEqual(["new"]);
    });
});

describe("closing the page", () => {

    it("asks first while something typed is not stored", async () => {
        const cell = setup(text, "a");
        expect(asksBeforeClosing()).toBe(false);
        cell.type("b");
        expect(asksBeforeClosing()).toBe(true);
        await wait(450);
        expect(asksBeforeClosing()).toBe(true);
        await cell.land(0);
        expect(asksBeforeClosing()).toBe(false);
    });

    it("does not ask after Escape", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.escape();
        await wait(450);
        expect(asksBeforeClosing()).toBe(false);
    });
});

describe("a save the server refuses", () => {

    it("says so when the cell has scrolled out of the table", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        cell.scrollAway();
        await wait(0);
        await cell.refuse(0);
        expect(cell.sent).toEqual(["ab"]);
        expect(toasts).toEqual([expect.objectContaining({ title: "error_saving_entity", message: "Title: refused" })]);
    });

    it("is the cell's own to say while it is there", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        await cell.refuse(0);
        expect(toasts).toEqual([]);
    });
});

it("a value the server refused can be sent again", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const cell = setup(text, "a");
    cell.type("b");
    await wait(450);
    await cell.refuse(0);
    cell.type("c");
    await wait(450);
    cell.set("ab");
    await wait(450);
    expect(cell.sent).toEqual(["ab", "abc", "ab"]);
    log.mockRestore();
});

describe("a save that was refused", () => {

    it("does not take the editor from under the cursor", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        const editor = cell.editor();
        cell.type("c");
        await cell.refuse(0);
        expect(cell.error()).toBe("refused");
        expect(cell.editor()).toBe(editor);
        expect(editor.value).toBe("abc");
        await wait(450);
        await cell.land(1);
        expect(cell.sent).toEqual(["ab", "abc"]);
        expect(cell.editor()).toBe(editor);
    });

    it("is not said of the stored value once that is typed back", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        await cell.refuse(0);
        cell.set("a");
        await wait(450);
        expect(cell.sent).toEqual(["ab"]);
        expect(cell.error()).toBeUndefined();
    });

    it("is not said of the stored value after Escape", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        await cell.refuse(0);
        // The message is an open tooltip, which takes the key.
        cell.pressEscape();
        expect(cell.isLeft()).toBe(true);
        await wait(450);
        expect(cell.sent).toEqual(["ab"]);
        expect(cell.shown()).toBe("a");
        expect(cell.error()).toBeUndefined();
    });

    it("is tried again when the same is typed again, with an earlier save not shown yet", async () => {
        const cell = setup(text, "a");
        cell.type("b");
        await wait(450);
        await cell.land(0);
        cell.type("c");
        await wait(450);
        await cell.refuse(1);
        cell.set("abcd");
        cell.set("abc");
        cell.leave();
        await wait(450);
        cell.enter();
        cell.set("ab");
        await wait(450);
        cell.set("abc");
        await wait(450);
        expect(cell.sent).toEqual(["ab", "abc", "abc"]);
    });
});
