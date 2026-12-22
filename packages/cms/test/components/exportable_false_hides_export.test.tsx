/**
 * @jest-environment jsdom
 */
/**
 * `exportable: false` removes Export from the collection toolbar.
 *
 * The flag was typed, carried through Studio's serializer and the panel's
 * collection merge, and read nowhere: `ExportCollectionAction` only looked at
 * the object form (for its extra fields), and the toolbar rendered Export
 * whatever the collection said.
 *
 * Import creates rows, so it is offered to whoever may create one, as Add is.
 */
import React from "react";
import type { AdminCollection } from "@corabase/cms-types";
import { describe, expect, jest, test } from "@jest/globals";
import { render, screen } from "@testing-library/react";

const mockPermissions = { canCreate: true };

jest.mock("@corabase/app", () => {
    const actual = jest.requireActual("@corabase/app") as Record<string, unknown>;
    const overrides: Record<string, unknown> = {
        useLargeLayout: () => true,
        useTranslation: () => ({ t: (key: string) => key }),
        useSlot: () => [],
        usePermissions: () => ({ canCreate: () => mockPermissions.canCreate, canDelete: () => false })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides) ? overrides[key] : actual[key as string]
    });
});
jest.mock("../../src/hooks/useAdminContext", () => ({ useAdminContext: () => ({}) }));
jest.mock("../../src/data_export/export", () => ({ ExportCollectionAction: () => <button>export</button> }));
jest.mock("../../src/data_import/import", () => ({ ImportCollectionAction: () => <button>import</button> }));

import { CollectionViewActions } from "../../src/components/CollectionViewBinding/CollectionViewActions";
import { fakeSelectionController, fakeTableController } from "../helpers/fakes";

function renderActions(exportable: AdminCollection["exportable"]) {
    const collection: AdminCollection = { slug: "posts", name: "Posts", properties: {}, exportable };
    return render(<CollectionViewActions
        collection={collection}
        path={"posts"}
        relativePath={"posts"}
        parentCollectionSlugs={[]}
        parentEntityIds={[]}
        selectionEnabled={false}
        onNewClick={() => undefined}
        onMultipleDeleteClick={() => undefined}
        selectionController={fakeSelectionController()}
        tableController={fakeTableController()}
        openNewDocument={() => undefined}/>);
}

describe("the collection toolbar's Import", () => {

    test("is not offered to someone who may not create a row", async () => {
        mockPermissions.canCreate = false;
        try {
            renderActions(undefined);
            expect(await screen.findByText("export")).toBeTruthy();
            expect(screen.queryByText("import")).toBeNull();
        } finally {
            mockPermissions.canCreate = true;
        }
    });
});

describe("the collection toolbar's Export", () => {

    test("is offered by default", async () => {
        renderActions(undefined);
        expect(await screen.findByText("export")).toBeTruthy();
    });

    test("is offered with an export config", async () => {
        renderActions({ additionalFields: [] });
        expect(await screen.findByText("export")).toBeTruthy();
    });

    test("is gone with `exportable: false`, and Import stays", async () => {
        renderActions(false);
        expect(await screen.findByText("import")).toBeTruthy();
        expect(screen.queryByText("export")).toBeNull();
    });
});
