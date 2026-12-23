/**
 * The text in a table cell belongs to whoever is typing it.
 *
 * It is reported when the typing pauses, and comes back as `value` once it is
 * saved. An answer that takes about a second comes back after the next words
 * were typed, and put the shorter text back over them.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { VirtualTableInput } from "../src";

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

const pause = () => act(() => {
    jest.advanceTimersByTime(450);
});
const input = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const type = (text: string) => fireEvent.change(input(), { target: { value: input().value + text } });

function setup(initial: string) {
    const saved: (string | null)[] = [];
    const cell = (value: string) => <VirtualTableInput value={value} focused disabled={false} updateValue={(next) => saved.push(next)}/>;
    const { rerender, unmount } = render(cell(initial));
    return { saved, unmount, comesBack: (value: string) => rerender(cell(value)) };
}

test("a saved text that comes back late does not replace what was typed since", () => {
    const { saved, comesBack } = setup("");
    type("one ");
    pause();
    type("two ");
    pause();
    type("three");
    comesBack("one ");
    expect(input().value).toBe("one two three");
    comesBack("one two ");
    expect(input().value).toBe("one two three");
    pause();
    expect(saved).toEqual(["one ", "one two ", "one two three"]);
});

test("a text changed elsewhere shows, one that was typed here before included", () => {
    const { comesBack } = setup("a");
    type("b");
    pause();
    comesBack("ab");
    comesBack("theirs");
    expect(input().value).toBe("theirs");
    comesBack("ab");
    expect(input().value).toBe("ab");
});

test("what is typed when the cell goes is reported once, at once", () => {
    const { saved, unmount } = setup("a");
    type("b");
    unmount();
    expect(saved).toEqual(["ab"]);
    pause();
    expect(saved).toEqual(["ab"]);
});
