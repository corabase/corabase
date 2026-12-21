/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import { EntityReference, EntityRelation, type AdminCollection, type ArrayProperty, type Entity, type Relation, type RelationProperty } from "@corabase/cms-types";
import type { EntitySelectionProps } from "../../src/components/ReferenceTable/SelectionTableBinding";

/**
 * A held record the picker could not read reaches the field by its id alone.
 * The field keeps the reference or relation it already held for it, instead of
 * building one from a record with nothing in it.
 */

let dialog: Partial<EntitySelectionProps<Record<string, unknown>>> = {};
jest.mock("../../src/hooks/useSelectionDialog", () => ({
    useEntitySelectionDialog: (props: typeof dialog) => {
        dialog = props;
        return { open: () => undefined, close: () => undefined };
    }
}));

const tags: AdminCollection = {
    slug: "tags",
    name: "Tags",
    engine: "postgres",
    properties: { name: { type: "string", name: "Name" } }
};
jest.mock("../../src/hooks/navigation/contexts/CollectionRegistryContext", () => ({
    useCollectionRegistryController: () => ({ getCollection: () => tags })
}));
jest.mock("../../src/hooks/useReferencePaths", () => ({
    useReferencePaths: () => ({
        targetPath: (path: string) => path,
        referenceTo: (entity: Entity) => new EntityReference({ id: String(entity.id), path: entity.path })
    })
}));
jest.mock("../../src/components/ArrayContainer", () => ({ ArrayContainer: () => null }));
jest.mock("../../src/preview", () => ({ ReferencePreview: () => null, RelationPreview: () => null }));
jest.mock("../../src/components/CollectionTableBinding/fields/CompactEntityCellField", () => ({
    CompactEntityCellField: () => null,
    CompactEntityLine: () => null
}));

import { fakeFieldProps, fakeFormContext } from "../helpers/fakes";
import { ArrayOfReferencesFieldBinding } from "../../src/form/field_bindings/ArrayOfReferencesFieldBinding";
import { MultipleRelationFieldBinding } from "../../src/form/field_bindings/MultipleRelationFieldBinding";
import { ReferenceFilterField } from "../../src/components/SelectableTable/filters/ReferenceFilterField";
import { TableRelationFieldInternal } from "../../src/components/CollectionTableBinding/fields/TableRelationField";
import { TableMultipleRelationFieldInternal } from "../../src/components/CollectionTableBinding/fields/TableMultipleRelationField";
import { TableReferenceFieldInternal } from "../../src/components/CollectionTableBinding/fields/TableReferenceField";

const relation: Relation = { kind: "manyToMany", target: () => tags };
const heldRelation = new EntityRelation("9", "tags", { id: "9", path: "tags", values: { name: "nine" } });
const heldReference = new EntityReference({ id: "9", path: "tags", driver: "other" });
const picked: Entity[] = [
    { id: "9", path: "tags", values: {} },
    { id: "2", path: "tags", values: { name: "two" } }
];

const written = jest.fn<(value: unknown) => void>();
function pick(): unknown[] {
    dialog.onMultipleEntitiesSelected?.(picked);
    const value = written.mock.lastCall?.[0];
    if (!Array.isArray(value)) throw new Error("no list was written");
    return value;
}

beforeEach(() => {
    dialog = {};
    written.mockClear();
});

describe("a held value whose record the picker could not read", () => {

    it("stays as it was in a relation cell", () => {
        render(<TableRelationFieldInternal name="Tags" relation={relation} collection={tags} multiselect={true}
            internalValue={[heldRelation]} updateValue={written} disabled={false} size="m"/>);
        const value = pick();
        expect(value[0]).toBe(heldRelation);
        expect(value[1]).toMatchObject({ id: "2" });
    });

    it("stays as it was in a to-many relation cell", () => {
        render(<TableMultipleRelationFieldInternal name="Tags" relation={relation} collection={tags}
            internalValue={[heldRelation]} updateValue={written} disabled={false} size="m"/>);
        expect(pick()[0]).toBe(heldRelation);
    });

    it("stays as it was in a reference cell", () => {
        render(<TableReferenceFieldInternal name="Tags" path="tags" collection={tags} multiselect={true}
            internalValue={[heldReference]} updateValue={written} disabled={false} size="m"/>);
        expect(pick()[0]).toBe(heldReference);
    });

    it("stays as it was in a reference filter", () => {
        render(<ReferenceFilterField name="Tags" path="tags" value={["in", [heldReference]]}
            setValue={filter => written(filter?.[1])} hidden={false} setHidden={() => undefined}/>);
        expect(pick()[0]).toBe(heldReference);
    });

    it("stays as it was in a form's reference list", () => {
        const property: ArrayProperty = { type: "array", name: "Tags", of: { type: "reference", path: "tags" } };
        const props = fakeFieldProps<ArrayProperty, EntityReference[]>(property, { propertyKey: "tags", value: [heldReference], setValue: written });
        render(<ArrayOfReferencesFieldBinding {...props}/>);
        expect(pick()[0]).toBe(heldReference);
    });

    it("stays as it was in a form's to-many relation", () => {
        const property: RelationProperty = { type: "relation", name: "Tags", relation };
        const posts: AdminCollection = { slug: "posts", name: "Posts", engine: "postgres", properties: { tags: property } };
        const props = fakeFieldProps(property, {
            propertyKey: "tags",
            value: [heldRelation],
            setValue: written,
            context: fakeFormContext({}, { collection: posts })
        });
        render(<MultipleRelationFieldBinding {...props}/>);
        expect(pick()[0]).toBe(heldRelation);
    });
});
