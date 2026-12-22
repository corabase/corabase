/**
 * A suggestion under a text field is a button: it was a `div` with a click
 * handler, so the keyboard could open the suggestions and take none.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Autocomplete, AutocompleteItem } from "../src";

test("a suggestion is reached by the keyboard, and does not submit the form it is in", () => {
    const onClick = jest.fn();
    const onSubmit = jest.fn((event: React.FormEvent) => event.preventDefault());
    render(
        <form onSubmit={onSubmit}>
            <Autocomplete open={true} setOpen={() => undefined}>
                <AutocompleteItem onClick={onClick}>Lisbon</AutocompleteItem>
            </Autocomplete>
        </form>
    );
    const item = screen.getByRole("button", { name: "Lisbon" });
    expect(item.tabIndex).toBe(0);
    fireEvent.click(item);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
});
