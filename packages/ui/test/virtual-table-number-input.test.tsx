/**
 * The text in a focused number cell belongs to whoever is typing it.
 *
 * A cell saves after a pause, and the value it saved comes straight back as a
 * prop. `1.` saves 1; writing `1` back over it turned the 5 typed next into
 * 15, and `0.0` then `5` saved 5 where 0.05 was meant.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { VirtualTableNumberInput } from "../src";

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

const pause = () => act(() => {
    jest.advanceTimersByTime(450);
});
const input = () => screen.getByRole<HTMLInputElement>("textbox");
const type = (characters: string) => {
    for (const character of characters) fireEvent.change(input(), { target: { value: input().value + character } });
};
const clear = () => fireEvent.change(input(), { target: { value: "" } });

let setExternally: (value: number | null) => void = () => undefined;

function Cell({ initial, saved, focused = true }: { initial: number | null; saved: (number | null)[]; focused?: boolean }) {
    const [value, setValue] = React.useState(initial);
    setExternally = setValue;
    return <VirtualTableNumberInput
        // The declared type leaves out the empty cell, which every caller has.
        value={value as number}
        focused={focused}
        disabled={false}
        updateValue={(next) => {
            saved.push(next);
            setValue(next);
        }}/>;
}

test.each([
    ["1.", "5", 1.5],
    ["1,", "5", 1.5],
    ["0.0", "5", 0.05],
    ["-0", ".5", -0.5],
    ["1.0", "5", 1.05]
])("%s, a pause, then %s saves %d", (before, after, expected) => {
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    clear();
    type(before);
    pause();
    expect(input().value).toBe(before.replace(",", "."));
    type(after);
    pause();
    expect(saved[saved.length - 1]).toBe(expected);
});

test("a lone minus saves nothing and stays while the cell is edited", () => {
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    fireEvent.change(input(), { target: { value: "-" } });
    pause();
    expect(input().value).toBe("-");
    expect(saved).toEqual([]);
    type("3");
    pause();
    expect(saved).toEqual([-3]);
});

test("an exponent not finished yet is not cut short", () => {
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    clear();
    type("-1e");
    pause();
    expect(input().value).toBe("-1e");
    type("2");
    pause();
    expect(saved[saved.length - 1]).toBe(-100);
});

test("a value changed elsewhere shows while the cell is focused", () => {
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    clear();
    type("1.");
    pause();
    act(() => setExternally(7));
    expect(input().value).toBe("7");
    act(() => setExternally(1));
    expect(input().value).toBe("1");
    act(() => setExternally(null));
    expect(input().value).toBe("");
    pause();
    expect(saved).toEqual([1]);
});

test("a save that comes back late does not replace what was typed since", () => {
    const saved: (number | null)[] = [];
    const cell = (value: number) => <VirtualTableNumberInput value={value} focused disabled={false} updateValue={(next) => saved.push(next)}/>;
    const { rerender } = render(cell(2));
    clear();
    type("1");
    pause();
    expect(saved).toEqual([1]);
    type(".5");
    rerender(cell(1));
    expect(input().value).toBe("1.5");
    pause();
    expect(saved).toEqual([1, 1.5]);
});

test("an earlier save that comes back after a later one replaces nothing", () => {
    const saved: (number | null)[] = [];
    const cell = (value: number) => <VirtualTableNumberInput value={value} focused disabled={false} updateValue={(next) => saved.push(next)}/>;
    const { rerender } = render(cell(2));
    clear();
    for (const digit of ["1", "3", "5"]) {
        type(digit);
        pause();
    }
    type("7");
    rerender(cell(1));
    expect(input().value).toBe("1357");
    rerender(cell(13));
    expect(input().value).toBe("1357");
    pause();
    expect(saved).toEqual([1, 13, 135, 1357]);
    // The first value again, typed over what was saved last: an edit.
    fireEvent.change(input(), { target: { value: "13" } });
    pause();
    expect(saved).toEqual([1, 13, 135, 1357, 13]);
});

test("leaving the cell saves what is typed and shows the number", () => {
    const saved: (number | null)[] = [];
    const { rerender } = render(<Cell initial={2} saved={saved}/>);
    clear();
    type("3.");
    rerender(<Cell initial={2} saved={saved} focused={false}/>);
    expect(saved).toEqual([3]);
    expect(input().value).toBe("3");
});

test("selecting a cell and leaving it saves nothing", () => {
    const saved: (number | null)[] = [];
    const { rerender } = render(<Cell initial={null} saved={saved}/>);
    pause();
    rerender(<Cell initial={null} saved={saved} focused={false}/>);
    pause();
    expect(saved).toEqual([]);
});

/** An integer past 2^53 is served as its digits; the cell shows them and saves them. */
test("an integer a number cannot hold is shown and saved digit for digit", () => {
    const saved: unknown[] = [];
    const cell = (value: number | string) => <VirtualTableNumberInput value={value} focused disabled={false} updateValue={(next, digits) => { saved.push(digits ?? next); }}/>;
    render(cell("9007199254740993"));
    expect(input().value).toBe("9007199254740993");
    pause();
    expect(saved).toEqual([]);

    fireEvent.change(input(), { target: { value: "9007199254740995" } });
    pause();
    expect(saved).toEqual(["9007199254740995"]);
    fireEvent.change(input(), { target: { value: "12" } });
    pause();
    expect(saved).toEqual(["9007199254740995", 12]);
});

/**
 * A long number arrives already rounded to a double, so the text in the cell is
 * all that says whether anybody edited it. Read back as digits it no longer
 * equalled the number, and one click on the cell stored the rounded value.
 */
describe.each([
    ["a numeric past 2^53", 1234567890123456800],
    ["a numeric rounded to an integer", 9007199254740994],
    ["a double", 1e18],
    ["a long fraction", 0.12345678901234568],
    ["digits", "9007199254740993"]
])("%s", (_name, value) => {
    const cell = (saved: unknown[], focused: boolean) => <VirtualTableNumberInput value={value}
        focused={focused}
        disabled={false}
        updateValue={(next, digits) => { saved.push(digits ?? next); }}/>;

    test("clicked and left saves nothing", () => {
        const saved: unknown[] = [];
        const { rerender } = render(cell(saved, true));
        pause();
        rerender(cell(saved, false));
        pause();
        expect(saved).toEqual([]);
    });

    test("typed over and put back to the text it had saves nothing", () => {
        const saved: unknown[] = [];
        const { rerender } = render(cell(saved, true));
        const text = input().value;
        type("1");
        fireEvent.change(input(), { target: { value: text } });
        pause();
        rerender(cell(saved, false));
        pause();
        expect(saved).toEqual([]);
    });
});

/**
 * Escape puts back what the cell had. Saved over by a pause, a numeric with
 * more digits than a double holds could only be put back rounded: the stored
 * 123456789012345678913.5 was 123456789012345680000 after the Escape.
 */
test("a number that may have come rounded is saved over only as the cell is left", () => {
    const saved: (number | null)[] = [];
    const { rerender } = render(<Cell initial={123456789012345680000} saved={saved}/>);
    fireEvent.change(input(), { target: { value: "12" } });
    pause();
    expect(saved).toEqual([]);
    rerender(<Cell initial={123456789012345680000} saved={saved} focused={false}/>);
    expect(saved).toEqual([12]);
});

test.each([
    [".5", ".5", 0.5],
    [",5", ".5", 0.5],
    ["-.5", "-.5", -0.5],
    ["-5abc", "-5", -5]
])("%s typed is %s, and saves %d", (typed, shown, expected) => {
    // Without its point `.5` was the number 5, and after a minus the box took any text.
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    clear();
    type(typed);
    expect(input().value).toBe(shown);
    pause();
    expect(saved).toEqual([expected]);
});

test("a point with no digit yet saves nothing", () => {
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    fireEvent.change(input(), { target: { value: "." } });
    pause();
    expect(input().value).toBe(".");
    expect(saved).toEqual([]);
});

test("a number past what a number can hold saves nothing", () => {
    // It read as Infinity, which goes out as null: the stored number was erased.
    const saved: (number | null)[] = [];
    render(<Cell initial={2} saved={saved}/>);
    fireEvent.change(input(), { target: { value: "1e999" } });
    pause();
    expect(saved).toEqual([]);
});
