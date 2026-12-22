/**
 * Files that were all refused are not files added.
 */
import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { FileUpload } from "../src";

test("a FileUpload reports added files only when there are some", async () => {
    const onFilesAdded = jest.fn();
    const onFilesRejected = jest.fn();
    const { container } = render(<FileUpload accept={{ "image/*": [] }} onFilesAdded={onFilesAdded} onFilesRejected={onFilesRejected}/>);
    const input = container.querySelector("input");
    if (!input) throw new Error("no input");
    const text = new File(["x"], "notes.txt", { type: "text/plain" });
    const image = new File(["x"], "photo.png", { type: "image/png" });
    await act(async () => {
        fireEvent.change(input, { target: { files: [text] } });
    });
    expect(onFilesRejected).toHaveBeenCalledTimes(1);
    expect(onFilesAdded).not.toHaveBeenCalled();
    await act(async () => {
        fireEvent.change(input, { target: { files: [text, image] } });
    });
    expect(onFilesAdded).toHaveBeenCalledTimes(1);
    expect(onFilesAdded.mock.calls[0][0]).toEqual([image]);
});
