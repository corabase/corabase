import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DateTimeField, VirtualTableDateField } from "../src";

/**
 * A date typed in part is not an emptied date.
 *
 * A native date input has no value while its segments make no date: "31" typed
 * over the day of a date in February, or one segment deleted. Both were taken
 * for an emptied field, and a table cell stored NULL over the date 400 ms later.
 */
describe("a date typed in part", () => {

    const stored = new Date("2026-02-10T00:00:00.000Z");
    const other = new Date("2026-05-10T00:00:00.000Z");

    /** What the browser reports: no value, and whether some segment still holds something. */
    function empty(input: HTMLInputElement, inPart: boolean) {
        Object.defineProperty(input, "validity", { value: { badInput: inPart }, configurable: true });
        fireEvent.change(input, { target: { value: "" } });
    }

    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    function renderField(initial: Date | null) {
        const written: (Date | null)[] = [];

        function Field() {
            const [value, setValue] = useState<Date | null>(initial);
            return <DateTimeField aria-label="Due" timezone="UTC" value={value} onChange={(next) => {
                written.push(next);
                setValue(next);
            }}/>;
        }

        render(<Field/>);
        const input = screen.getByLabelText<HTMLInputElement>("Due");
        fireEvent.focus(input);
        return { written, input };
    }

    it("leaves the date as it was", () => {
        const { written, input } = renderField(stored);
        empty(input, true);
        fireEvent.blur(input);
        expect(written).toEqual([]);
        expect(input.value).toBe("2026-02-10");
    });

    it("gives up the whole edit, not its last step", () => {
        const { written, input } = renderField(stored);
        fireEvent.change(input, { target: { value: "2026-05-10" } });
        empty(input, true);
        fireEvent.blur(input);
        expect(written).toEqual([other, stored]);
        expect(input.value).toBe("2026-02-10");
    });

    it("emptied, one segment after the other, is empty", () => {
        const { written, input } = renderField(stored);
        empty(input, true);
        // The rest is deleted without another event.
        Object.defineProperty(input, "validity", { value: { badInput: false }, configurable: true });
        expect(written).toEqual([]);
        fireEvent.blur(input);
        expect(written).toEqual([null]);
    });

    it("writes nothing when an empty field is entered and left", () => {
        const { written, input } = renderField(null);
        fireEvent.blur(input);
        expect(written).toEqual([]);
    });

    function renderCell() {
        const written: (Date | null)[] = [];

        function Cell() {
            const [value, setValue] = useState<Date | null>(stored);
            return <VirtualTableDateField name="Due" timezone="UTC" internalValue={value} focused disabled={false} updateValue={(next) => {
                written.push(next);
                setValue(next);
            }}/>;
        }

        render(<Cell/>);
        const input = screen.getByLabelText<HTMLInputElement>("Due");
        fireEvent.focus(input);
        const wait = () => act(() => { jest.advanceTimersByTime(1000); });
        return { written, input, wait };
    }

    it("stores nothing from a table cell", () => {
        const { written, input, wait } = renderCell();
        empty(input, true);
        wait();
        fireEvent.blur(input);
        wait();
        expect(written).toEqual([]);
        expect(input.value).toBe("2026-02-10");
    });

    // "31" typed over the day passes through the 3rd.
    it("stores nothing of the dates it passed through", () => {
        const { written, input, wait } = renderCell();
        fireEvent.change(input, { target: { value: "2026-02-03" } });
        empty(input, true);
        wait();
        fireEvent.blur(input);
        wait();
        expect(written).toEqual([]);
        expect(input.value).toBe("2026-02-10");
    });

    it("emptied in a table cell stores NULL, once", () => {
        const { written, input, wait } = renderCell();
        empty(input, false);
        wait();
        fireEvent.blur(input);
        wait();
        expect(written).toEqual([null]);
    });

    it("Escape after emptying a table cell stores nothing", () => {
        const { written, input, wait } = renderCell();
        empty(input, false);
        fireEvent.keyDown(input, { key: "Escape" });
        fireEvent.blur(input);
        wait();
        expect(written).toEqual([]);
        expect(input.value).toBe("2026-02-10");
    });
});
