/**
 * A TextField given a `defaultValue` shows it and then holds its own text.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { TextField } from "../src";

describe.each([false, true])("TextField, multiline: %s", (multiline) => {
    const field = () => screen.getByLabelText<HTMLInputElement>("Name");
    const shrunk = () => screen.getByText("Name").getAttribute("data-shrink") ?? screen.getByText("Name").className;

    test("holds its own text from a defaultValue", () => {
        const onChange = jest.fn();
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        render(<TextField label="Name" multiline={multiline} defaultValue="hello" onChange={onChange}/>);
        expect(field().value).toBe("hello");
        const withText = shrunk();
        fireEvent.change(field(), { target: { value: "" } });
        expect(field().value).toBe("");
        // The label rests in the empty box, and is out of the way of a text.
        expect(shrunk()).not.toBe(withText);
        fireEvent.change(field(), { target: { value: "typed" } });
        expect(field().value).toBe("typed");
        expect(shrunk()).toBe(withText);
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(error).not.toHaveBeenCalled();
        error.mockRestore();
    });

    test("a value wins over a defaultValue", () => {
        const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
        render(<TextField label="Name" multiline={multiline} value="held" defaultValue="hello" onChange={() => undefined}/>);
        expect(field().value).toBe("held");
        fireEvent.change(field(), { target: { value: "typed" } });
        expect(field().value).toBe("held");
        expect(error).not.toHaveBeenCalled();
        error.mockRestore();
    });
});
