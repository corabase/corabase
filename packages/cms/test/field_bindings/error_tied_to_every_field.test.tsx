/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, render, screen, within } from "@testing-library/react";

/**
 * The error under a field is read with the field, whatever draws it.
 *
 * A field with one control describes that control. One with several — a list,
 * a map, a picked record — is a group named by the property, and the group is
 * described: which of its controls the error is about, the form cannot say.
 */

const authors: CollectionConfig = {
    slug: "authors",
    name: "Authors",
    table: "authors",
    properties: { name: { name: "Name", type: "string" } }
};
const noop = () => undefined;
const storage = { uploadFile: noop, getDownloadURL: noop };

jest.mock("../../src/hooks/useSelectionDialog", () => ({
    useEntitySelectionDialog: () => ({ open: noop, close: noop })
}));
jest.mock("../../src/hooks/useSidePanel", () => ({
    useSidePanel: () => ({ open: noop, close: noop, replace: noop })
}));
jest.mock("../../src/hooks/navigation/contexts/CollectionRegistryContext", () => ({
    useCollectionRegistryController: () => ({
        getCollection: () => authors,
        resolveCollectionPath: (path: string) => path,
        resolveDataPath: (path: string) => path
    })
}));
jest.mock("@corabase/app", () => {
    const auth = { user: null, getAuthToken: async () => "token" };
    const overrides: Record<string, unknown> = {
        useAuthController: () => auth,
        useCorabaseClient: () => undefined,
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: "en" }),
        useData: () => ({ table: () => ({ find: async () => ({ data: [], meta: { hasMore: false } }) }) }),
        usePermissions: () => ({ canCreate: () => false }),
        useSnackbarController: () => ({ open: noop }),
        useStorageSource: () => storage,
        useRelationSelector: () => ({ items: [], isLoading: false, hasMore: false, search: noop, loadMore: noop }),
        useStorageUploadController: () => ({
            internalValue: [],
            setInternalValue: noop,
            onFilesAdded: noop,
            storage: {},
            onFileUploadComplete: noop,
            storagePathBuilder: () => "x",
            multipleFilesSupported: false,
            resolvedStorageSource: storage
        })
    };
    return new Proxy({}, {
        get: (_target, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { CorabaseI18nProvider } from "@corabase/app";
import type { AdminCollection, ArrayProperty, CollectionConfig, NumberProperty, Property, StringProperty } from "@corabase/cms-types";
import type { FieldProps } from "../../src/types/fields";
import { fakeFieldProps, fakeFormContext } from "../helpers/fakes";
import { SelectFieldBinding } from "../../src/form/field_bindings/SelectFieldBinding";
import { MultiSelectFieldBinding } from "../../src/form/field_bindings/MultiSelectFieldBinding";
import { DateTimeFieldBinding } from "../../src/form/field_bindings/DateTimeFieldBinding";
import { SwitchFieldBinding } from "../../src/form/field_bindings/SwitchFieldBinding";
import { UserSelectFieldBinding } from "../../src/form/field_bindings/UserSelectFieldBinding";
import { RelationFieldBinding } from "../../src/form/field_bindings/RelationFieldBinding";
import { ReferenceFieldBinding } from "../../src/form/field_bindings/ReferenceFieldBinding";
import { ArrayOfReferencesFieldBinding } from "../../src/form/field_bindings/ArrayOfReferencesFieldBinding";
import { StorageUploadFieldBinding } from "../../src/form/field_bindings/StorageUploadFieldBinding";
import { KeyValueFieldBinding } from "../../src/form/field_bindings/KeyValueFieldBinding";
import { VectorFieldBinding } from "../../src/form/field_bindings/VectorFieldBinding";
import { MapFieldBinding } from "../../src/form/field_bindings/MapFieldBinding";
import { RepeatFieldBinding } from "../../src/form/field_bindings/RepeatFieldBinding";
import { BlockFieldBinding } from "../../src/form/field_bindings/BlockFieldBinding";
import { ArrayCustomShapedFieldBinding } from "../../src/form/field_bindings/ArrayCustomShapedFieldBinding";

const posts: AdminCollection = { slug: "posts", name: "Posts", table: "posts", properties: {} };

type Shown = { showError: boolean, error: string | undefined };

function props<P extends Property, C = unknown>(property: P, shown: Shown): FieldProps<P, C> {
    return fakeFieldProps<P, C>(property, {
        propertyKey: "field",
        disabled: false,
        isSubmitting: false,
        autoFocus: false,
        touched: true,
        includeDescription: false,
        partOfArray: false,
        minimalistView: false,
        hideLabel: true,
        context: fakeFormContext({}, { collection: posts }),
        ...shown
    });
}

const name = "Status";
const draft = [{ id: "draft", label: "Draft" }];
const belongsTo = { kind: "belongsTo", target: () => authors } as const;

const fields: [string, string, (shown: Shown) => React.ReactElement][] = [
    ["select", "combobox", shown => <SelectFieldBinding {...props<StringProperty | NumberProperty>({ type: "string", name, enum: draft }, shown)}/>],
    ["multi-select", "button", shown => <MultiSelectFieldBinding {...props<ArrayProperty>({ type: "array", name, of: { type: "string", enum: draft } }, shown)}/>],
    ["date", "", shown => <DateTimeFieldBinding {...props({ type: "date", name }, shown)}/>],
    ["switch", "switch", shown => <SwitchFieldBinding {...props({ type: "boolean", name }, shown)}/>],
    ["user", "button", shown => <UserSelectFieldBinding {...props({ type: "string", name, admin: { clearable: true } }, shown)}/>],
    ["relation", "button", shown => <RelationFieldBinding {...props({ type: "relation", name, relation: belongsTo }, shown)}/>],
    ["storage", "button", shown => <StorageUploadFieldBinding {...props<StringProperty | ArrayProperty>({ type: "string", name, storage: { storagePath: "x" } }, shown)}/>],
    ["relation picked in a dialog", "group", shown => <RelationFieldBinding {...props({ type: "relation", name, relation: belongsTo, admin: { widget: "dialog" } }, shown)}/>],
    ["to-many relation picked in a dialog", "group", shown => <RelationFieldBinding {...props({ type: "relation", name, relation: { kind: "manyToMany", target: () => authors }, admin: { widget: "dialog" } }, shown)}/>],
    ["reference", "group", shown => <ReferenceFieldBinding {...props({ type: "reference", name, path: "authors" }, shown)}/>],
    ["list of references", "group", shown => <ArrayOfReferencesFieldBinding {...props<ArrayProperty>({ type: "array", name, of: { type: "reference", path: "authors" } }, shown)}/>],
    ["key-value", "group", shown => <KeyValueFieldBinding {...props({ type: "map", name, keyValue: true }, shown)}/>],
    ["vector", "group", shown => <VectorFieldBinding {...props({ type: "vector", name, dimensions: 3 }, shown)}/>],
    ["map", "group", shown => <MapFieldBinding {...props({ type: "map", name, properties: {} }, shown)}/>],
    ["list", "group", shown => <RepeatFieldBinding {...props<ArrayProperty>({ type: "array", name, of: { type: "string" } }, shown)}/>],
    ["list of blocks", "group", shown => <BlockFieldBinding {...props({ type: "array", name, oneOf: { properties: { text: { type: "string" } } } }, shown)}/>],
    ["tuple", "group", shown => <ArrayCustomShapedFieldBinding {...props({ type: "array", name, of: [] }, shown)}/>]
];

async function show(field: React.ReactElement) {
    await act(async () => { render(<CorabaseI18nProvider locale="en">{field}</CorabaseI18nProvider>); });
}
/** The control, or the group of them, that says it is the property's. */
function named(role: string): HTMLElement {
    // A date input has no role.
    if (!role) return screen.getByLabelText(name);
    return screen.getByRole(role, { name: new RegExp(`^${name}`) });
}

describe("the error of a field", () => {
    it.each(fields)("is read with a %s field", async (_kind, role, field) => {
        await show(field({ showError: true, error: "Is required" }));
        const control = named(role);
        expect(document.getElementById(control.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Is required");
        // Something in it, or it, takes the focus.
        if (role === "group" && !["map", "tuple"].includes(_kind)) expect(within(control).getAllByRole("button").length).toBeGreaterThan(0);
        else if (role !== "group") expect(control.tabIndex).toBe(0);
    });

    it.each(fields)("is not named by a %s field that has none", async (_kind, role, field) => {
        await show(field({ showError: false, error: undefined }));
        expect(named(role).getAttribute("aria-describedby")).toBeNull();
    });
});
