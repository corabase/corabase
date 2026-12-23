import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DateTimeField, VirtualTableDateField } from "../src";

/**
 * A date is shown to the minute, or to the day, and stored to the microsecond.
 * The text the field opened with, typed again, is the stored date and not an
 * edit: read back from the text it lost its seconds, and a date column's text
 * its time of day.
 */
describe("a date typed over and put back", () => {

    const stored = new Date("2024-05-05T10:20:30.123Z");

    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    test.each([
        ["date_time", "2024-05-06T10:20", new Date("2024-05-06T10:20:00.000Z")],
        ["date", "2024-05-06", new Date("2024-05-06T00:00:00.000Z")]
    ] as const)("is the stored date in a %s field", (mode, other, otherDate) => {
        const written: (Date | null)[] = [];

        function Field() {
            const [value, setValue] = useState<Date | null>(stored);
            return <DateTimeField aria-label="Made" mode={mode} timezone="UTC" value={value} onChange={(next) => {
                written.push(next);
                setValue(next);
            }}/>;
        }

        render(<Field/>);
        const input = screen.getByLabelText<HTMLInputElement>("Made");
        const text = input.value;
        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: other } });
        fireEvent.change(input, { target: { value: text } });
        expect(written).toEqual([otherDate, stored]);
    });

    test("saves nothing in a table cell", () => {
        const updateValue = jest.fn();
        render(<VirtualTableDateField name="Made" mode="date_time" timezone="UTC" internalValue={stored} updateValue={updateValue} focused disabled={false}/>);
        const input = screen.getByLabelText<HTMLInputElement>("Made");
        const text = input.value;
        fireEvent.focus(input);
        fireEvent.change(input, { target: { value: "2024-05-06T10:20" } });
        fireEvent.change(input, { target: { value: text } });
        fireEvent.blur(input);
        act(() => {
            jest.advanceTimersByTime(500);
        });
        expect(updateValue).not.toHaveBeenCalled();
    });
});
