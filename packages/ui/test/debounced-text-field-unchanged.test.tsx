/**
 * A field entered and left without typing reports nothing.
 */
import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DebouncedTextField } from "../src";

describe("DebouncedTextField", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });
    const pause = () => act(() => {
        jest.advanceTimersByTime(200);
    });
    const field = () => screen.getByLabelText<HTMLInputElement>("Name");

    test.each([["a missing", undefined], ["a text", "orders"], ["a number", 5]])("%s value entered and left is not a change", (_name, value) => {
        const onChange = jest.fn();
        render(<DebouncedTextField aria-label="Name" value={value} onChange={onChange}/>);
        fireEvent.focus(field());
        fireEvent.blur(field());
        pause();
        expect(onChange).not.toHaveBeenCalled();
    });

    test("a text typed and deleted again before it is reported is not a change", () => {
        const onChange = jest.fn();
        render(<DebouncedTextField aria-label="Name" value={undefined} onChange={onChange}/>);
        fireEvent.change(field(), { target: { value: "a" } });
        fireEvent.change(field(), { target: { value: "" } });
        fireEvent.blur(field());
        pause();
        expect(onChange).not.toHaveBeenCalled();
    });

    test("a text reported and then deleted is, whether its owner keeps it or not", () => {
        for (const keeps of [true, false]) {
            const reported: string[] = [];
            const Owner = () => {
                const [value, setValue] = useState<string>();
                return <DebouncedTextField aria-label="Name" value={value} onChange={(e) => {
                    reported.push(e.target.value);
                    if (keeps) setValue(e.target.value);
                }}/>;
            };
            const { unmount } = render(<Owner/>);
            fireEvent.change(field(), { target: { value: "a" } });
            pause();
            fireEvent.change(field(), { target: { value: "" } });
            fireEvent.blur(field());
            expect(reported).toEqual(["a", ""]);
            unmount();
        }
    });

    test("starts from its defaultValue", () => {
        const onChange = jest.fn();
        render(<DebouncedTextField aria-label="Name" defaultValue="orders" onChange={onChange}/>);
        expect(field().value).toBe("orders");
        fireEvent.blur(field());
        expect(onChange).not.toHaveBeenCalled();
        fireEvent.change(field(), { target: { value: "order" } });
        fireEvent.blur(field());
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(field().value).toBe("order");
    });
});
