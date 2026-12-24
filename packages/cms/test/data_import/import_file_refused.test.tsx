/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { CorabaseI18nProvider, SnackbarProvider } from "@corabase/app";
import { ImportFileUpload } from "../../src/data_import/components/ImportFileUpload";

/** A picture dropped on the import, or two files at once: the drop did nothing, and nothing said so. */

function drop(...files: File[]) {
    const added = jest.fn();
    const { container } = render(<CorabaseI18nProvider locale="en"><SnackbarProvider>
        <ImportFileUpload onDataAdded={added}/>
    </SnackbarProvider></CorabaseI18nProvider>);
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files } });
    return added;
}

describe("a file the import cannot take", () => {
    it("says the type is not supported", async () => {
        const added = drop(new File(["x"], "pic.png", { type: "image/png" }));
        expect(await screen.findByText("Error uploading file: File type is not supported")).toBeTruthy();
        expect(added).not.toHaveBeenCalled();
    });

    it("says, once, that it takes one file", async () => {
        const csv = (name: string) => new File(["a,b\n1,2"], name, { type: "text/csv" });
        drop(csv("a.csv"), csv("b.csv"));
        expect(await screen.findAllByText("Error uploading file: Only one file can be added here")).toHaveLength(1);
    });
});
