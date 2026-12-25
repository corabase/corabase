/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CorabaseI18nProvider, SnackbarProvider } from "@corabase/app";
import { RenameGroupDialog } from "../../src/components/HomePage/RenameGroupDialog";
import { ImportCollectionAction } from "../../src/data_import/import/ImportCollectionAction";
import { fakeCorabaseContext, fakeRowSelectionController, fakeRowTableController } from "../helpers/fakes";

/** Escape closes a dialog. These two had no `onOpenChange`, and stayed. */

const around = (children: React.ReactNode) => render(
    <CorabaseI18nProvider locale="en"><SnackbarProvider>{children}</SnackbarProvider></CorabaseI18nProvider>
);

describe("Escape", () => {
    it("closes the import", async () => {
        around(<ImportCollectionAction
            collection={{ slug: "products", name: "Products", properties: {} }}
            path="products"
            relativePath="products"
            parentCollectionSlugs={[]}
            parentRowIds={[]}
            selectionController={fakeRowSelectionController()}
            tableController={fakeRowTableController()}
            openNewDocument={() => undefined}
            context={fakeCorabaseContext()}/>);
        fireEvent.click(await screen.findByRole("button", { name: "Import" }));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Import data" }), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("closes the renaming of a group, and renames nothing", async () => {
        const onClose = jest.fn();
        const onRename = jest.fn();
        around(<RenameGroupDialog open initialName="Shop" existingGroupNames={[]} onClose={onClose} onRename={onRename}/>);
        fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onRename).not.toHaveBeenCalled();
    });
});
