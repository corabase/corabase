/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react";
import type { AdminCollection, DialogControllerEntryProps } from "@corabase/cms-types";
import { fakeCorabaseContext, fakeRowSelectionController } from "../helpers/fakes";

/**
 * The question before a record is deleted shows the record. It is drawn by the
 * dialogs controller, at `<Corabase>` and outside the admin's own providers, so
 * each relation of the record read "Collection not found: customers".
 */
jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useData: () => ({ table: () => ({}) }),
        useSnackbarController: () => ({ open: () => undefined, close: () => undefined })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
jest.mock("../../src/hooks", () => ({ useAdminContext: () => ({}) }));
jest.mock("../../src/components/EntityViewBinding", () => {
    const { useCollectionRegistryController } = jest.requireActual("../../src/hooks/navigation/contexts") as
        typeof import("../../src/hooks/navigation/contexts");
    return {
        RowViewBinding: () => <p>{useCollectionRegistryController().getCollection("customers")?.name ?? "not found"}</p>
    };
});

import { CorabaseI18nProvider } from "@corabase/app";
import { deleteRowAction } from "../../src/components/common/default_entity_actions";

const collectionOf = (slug: string, name: string): AdminCollection => ({ slug, name, singularName: name, properties: {} });

describe("the question before a record is deleted", () => {
    it("finds the tables the record refers to, and is named by its title", async () => {
        let entry: DialogControllerEntryProps | undefined;
        const base = fakeCorabaseContext();
        const customers = collectionOf("customers", "Customers");
        deleteRowAction.onClick({
            view: "collection",
            row: { id: "o1" },
            id: "o1",
            path: "orders",
            collection: collectionOf("orders", "Order"),
            context: {
                ...base,
                dialogsController: {
                    open: (opened: DialogControllerEntryProps) => {
                        entry = opened;
                        return { closeDialog: () => undefined };
                    },
                    close: () => undefined
                },
                collectionRegistryController: {
                    getCollection: (path: string) => path === "customers" ? customers : undefined,
                    getRawCollection: () => undefined,
                    resolveDataPath: path => path,
                    resolveCollectionPath: path => path,
                    getParentReferencesFromPath: () => [],
                    getParentCollectionSlugs: () => [],
                    getParentEntityIds: () => [],
                    convertIdsToPaths: () => [],
                    initialised: true
                }
            },
            selectionController: fakeRowSelectionController()
        });
        const Opened = entry!.Component;
        await act(async () => {
            render(<CorabaseI18nProvider locale="en"><Opened open closeDialog={() => undefined}/></CorabaseI18nProvider>);
        });
        expect(await screen.findByRole("dialog", { name: "Would you like to delete this Order?" })).toBeTruthy();
        expect(screen.getByText("Customers")).toBeTruthy();
    });
});
