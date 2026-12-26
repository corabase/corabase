import React from "react";
import { expect, test } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { SearchBar } from "../src/components/SearchBar";
import { TextareaAutosize } from "../src/components/TextareaAutosize";
import { TextField } from "../src/components/TextField";

/**
 * What is typed is written in its own direction: Arabic from the right, with
 * its full stop at its left end. The page's direction is not the value's.
 */
test.each([
    ["a text field", <TextField key="1" aria-label="Value" value="مرحبا." onChange={() => undefined}/>],
    ["a text field of several lines", <TextField key="2" multiline aria-label="Value" value="مرحبا." onChange={() => undefined}/>],
    ["a box that grows with its text", <TextareaAutosize key="3" aria-label="Value" value="مرحبا." onChange={() => undefined}/>],
    ["a search box", <SearchBar key="4" placeholder="Value" onTextSearch={() => undefined}/>]
])("%s takes its direction from the text", (_name, field) => {
    render(field);
    expect(screen.getByLabelText("Value").getAttribute("dir")).toBe("auto");
});

test("a direction the caller gives stands", () => {
    render(<TextField aria-label="Value" dir="ltr" value="a" onChange={() => undefined}/>);
    expect(screen.getByLabelText("Value").getAttribute("dir")).toBe("ltr");
});
