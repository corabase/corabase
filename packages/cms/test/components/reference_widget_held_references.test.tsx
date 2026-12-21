/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import { EntityReference, type AdminCollection, type Entity } from "@corabase/cms-types";
import type { EntitySelectionProps } from "../../src/components/ReferenceTable/SelectionTableBinding";

/**
 * The picker a `ReferenceWidget` opens starts from the references it holds:
 * opened empty, the first row picked replaced all of them.
 */

let dialog: Partial<EntitySelectionProps<Record<string, unknown>>> = {};
jest.mock("../../src/hooks/useSelectionDialog", () => ({
    useEntitySelectionDialog: (props: typeof dialog) => {
        dialog = props;
        return { open: () => undefined, close: () => undefined };
    }
}));
const tags: AdminCollection = { slug: "tags", name: "Tags", properties: { name: { type: "string", name: "Name" } } };
jest.mock("../../src/hooks/navigation/contexts/CollectionRegistryContext", () => ({
    useCollectionRegistryController: () => ({ getCollection: () => tags })
}));
jest.mock("../../src/hooks/useReferencePaths", () => ({
    useReferencePaths: () => ({
        targetPath: (path: string) => path,
        referenceTo: (entity: Entity) => new EntityReference({ id: String(entity.id), path: entity.path })
    })
}));
jest.mock("../../src/preview", () => ({ ReferencePreview: () => null }));

import { ReferenceWidget, type ReferenceWidgetProps } from "../../src/components/ReferenceWidget";

const held = new EntityReference({ id: "1", path: "tags", driver: "other" });

it("opens the picker on the references it holds, and keeps them when one is added", () => {
    const selected = jest.fn<NonNullable<ReferenceWidgetProps<Record<string, unknown>>["onMultipleReferenceSelected"]>>();
    render(<ReferenceWidget path="tags" multiselect={true} size="small" value={[held]} onMultipleReferenceSelected={selected}/>);
    expect(dialog.selectedEntityIds).toEqual(["1"]);

    dialog.onMultipleEntitiesSelected?.([
        { id: "1", path: "tags", values: {} },
        { id: "2", path: "tags", values: { name: "two" } }
    ]);
    const references = selected.mock.lastCall?.[0].references;
    expect(references?.[0]).toBe(held);
    expect(references?.map(ref => ref.id)).toEqual(["1", "2"]);
});

it("opens a single picker on the reference it holds", () => {
    render(<ReferenceWidget path="tags" size="small" value={held} onReferenceSelected={() => undefined}/>);
    expect(dialog.selectedEntityIds).toEqual(["1"]);
});
