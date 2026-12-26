import React, { useEffect, useRef } from "react";
import { ArrayProperty, DateProperty, NumberProperty, Property, ReferenceProperty, RelationProperty, StringProperty, RowReference, RowRelation, AdminRow } from "@corabase/cms-types";
import { TableSize, useCustomizationController } from "@corabase/app";
import {
    VirtualTableInput,
    VirtualTableNumberInput,
    VirtualTableSwitch,
    VirtualTableDateField
} from "@corabase/ui";

import { VirtualTableSelect } from "./fields/VirtualTableSelect";
import { VirtualTableUserSelect } from "./fields/VirtualTableUserSelect";
import { TableStorageUpload } from "./fields/TableStorageUpload";
import { TableReferenceField } from "./fields/TableReferenceField";
import { TableRelationField } from "./fields/TableRelationField";
import { TableRelationSelectorField } from "./fields/TableRelationSelectorField";

import { getDatePropertyMode, getDatePropertyTimezone, getPreviewSizeFrom } from "../../preview/util";
import { blankTextOf } from "../../util/blank_text";
import { TableCellOpenerKind } from "./internal/TableCellOpener";

export interface TableFieldBindingProps<T = unknown> {
    propertyKey: string;
    property: Property;
    internalValue: T;
    updateValue: (newValue: T | null) => void;
    error?: Error;
    validationError?: Error;
    disabled: boolean;
    selected: boolean;
    size: TableSize;
    align: "left" | "center" | "right";
    entity: AdminRow<Record<string, unknown>>;
    path: string;
    openPopup?: (cellRect: DOMRect | undefined) => void;
    /**
     * Whether the cell's floating editor is open — its dropdown, its selection
     * dialog, its date picker. The cell's opener sets it as well as the
     * editor's own trigger, and it can be set before the editor has mounted.
     */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /**
     * What the cell shows at rest. An editor with a trigger shows this same
     * node in it, so selecting the cell changes its frame and nothing else.
     */
    preview?: React.ReactNode;
    /**
     * The cell's element. A floating editor opens against it rather than
     * against its own trigger, which can be taller than the cell clipping it.
     */
    anchorRef?: React.RefObject<HTMLElement | null>;
}

export interface TableFieldConfig {
    Component: React.ComponentType<TableFieldBindingProps>;
    /**
     * The opener the cell reveals on hover, and keeps shown while selected,
     * to open this editor in one click. None for editors that are the value
     * itself (a text input, a switch) or that draw their own (storage).
     */
    opener?: TableCellOpenerKind;
    fullHeight?: boolean;
    allowScroll?: boolean;
    removePadding?: boolean;
    showExpandIcon?: boolean;
    hideOverflow?: boolean;
    includeActions?: boolean;
}

export function isStorageProperty(property: Property) {
    if (property.type === "string" && property.admin?.markdown)
        return false;
    if (property.type === "string" && (property as StringProperty).storage)
        return true;
    if (property.type === "array") {
        if (Array.isArray(property.of)) {
            return false;
        } else {
            return ((property as ArrayProperty).of as Property)?.type === "string" &&
                ((property as ArrayProperty).of as StringProperty)?.storage
        }
    }
    return false;
}

/**
 * The keyboard a phone opens for the numbers of `property`. An iPhone's number
 * keyboards have no minus, so where a negative value is accepted none is named.
 */
function numberKeyboardOf({ validation }: NumberProperty): "numeric" | "decimal" | undefined {
    const refusesNegative = validation?.positive || (validation?.min ?? -1) >= 0 || (validation?.moreThan ?? -1) >= 0;
    if (!refusesNegative) return undefined;
    return validation?.integer ? "numeric" : "decimal";
}

export function getTableBindingForProperty(
    property: Property,
    selected: boolean
): TableFieldConfig | undefined {
    const isAStorageProperty = isStorageProperty(property);

    if (isAStorageProperty) {
        return {
            Component: StorageBindingComponent,
            includeActions: false,
            showExpandIcon: true,
            fullHeight: true,
            removePadding: true
        };
    } else if (selected && property.type === "number") {
        const numberProperty = property as NumberProperty;
        if (numberProperty.enum) {
            return {
                Component: ({ propertyKey, disabled, selected, size, error, validationError, internalValue, updateValue, open, onOpenChange, preview, anchorRef }: TableFieldBindingProps) => (
                    <VirtualTableSelect
                        name={propertyKey}
                        multiple={false}
                        disabled={disabled}
                        focused={selected}
                        valueType={"number"}
                        small={getPreviewSizeFrom(size) !== "medium"}
                        enumValues={numberProperty.enum!}
                        error={validationError ?? error}
                        internalValue={internalValue as string | number}
                        updateValue={updateValue}
                        open={open}
                        onOpenChange={onOpenChange}
                        preview={preview}
                        anchorRef={anchorRef}
                    />
                ),
                opener: "dropdown"
            };
        } else {
            return {
                Component: ({ propertyKey, align, error, validationError, selected, disabled, internalValue, updateValue }: TableFieldBindingProps) => (
                    <VirtualTableNumberInput
                        name={property.name ?? propertyKey}
                        align={align}
                        error={validationError ?? error}
                        focused={selected}
                        disabled={disabled}
                        value={internalValue as number}
                        inputMode={numberKeyboardOf(numberProperty)}
                        updateValue={(value, digits) => updateValue(digits ?? value)}
                    />
                ),
                allowScroll: true
            };
        }
    } else if (selected && property.type === "string") {
        const stringProperty = property as StringProperty;
        if (stringProperty.enum) {
            return {
                Component: ({ propertyKey, disabled, selected, size, error, validationError, internalValue, updateValue, open, onOpenChange, preview, anchorRef }: TableFieldBindingProps) => (
                    <VirtualTableSelect
                        name={propertyKey}
                        multiple={false}
                        focused={selected}
                        disabled={disabled}
                        valueType={"string"}
                        small={getPreviewSizeFrom(size) !== "medium"}
                        enumValues={stringProperty.enum!}
                        error={validationError ?? error}
                        internalValue={internalValue as string | number}
                        updateValue={updateValue}
                        open={open}
                        onOpenChange={onOpenChange}
                        preview={preview}
                        anchorRef={anchorRef}
                    />
                ),
                opener: "dropdown"
            };
        } else if (stringProperty.userSelect) {
            return {
                Component: ({ propertyKey, disabled, selected, size, error, validationError, internalValue, updateValue, open, onOpenChange, preview, anchorRef }: TableFieldBindingProps) => (
                    <VirtualTableUserSelect
                        name={propertyKey}
                        multiple={false}
                        focused={selected}
                        disabled={disabled}
                        small={getPreviewSizeFrom(size) !== "medium"}
                        error={validationError ?? error}
                        internalValue={internalValue as string}
                        updateValue={updateValue}
                        open={open}
                        onOpenChange={onOpenChange}
                        preview={preview}
                        anchorRef={anchorRef}
                    />
                ),
                opener: "dropdown"
            };
        } else if (stringProperty.admin?.markdown || !stringProperty.storage) {
            const markdown = Boolean(stringProperty.admin?.markdown);
            const multiline = Boolean(stringProperty.admin?.multiline) || markdown;
            return {
                Component: ({ propertyKey, error, validationError, disabled, selected, internalValue, updateValue }: TableFieldBindingProps) => {
                    const input = <VirtualTableInput
                        name={property.name ?? propertyKey}
                        error={validationError ?? error}
                        disabled={disabled}
                        multiline={multiline}
                        focused={selected}
                        value={internalValue as string}
                        // An emptied cell holds what an emptied form field does.
                        updateValue={(value) => updateValue(value === "" ? blankTextOf(property) : value)}
                    />;
                    // A cell draws markdown as `prose-sm`, on a 24px line. The
                    // source is edited on that line too, so a paragraph stays
                    // where it was when the cell is selected.
                    return markdown ? <div className={"flex w-full leading-6"}>{input}</div> : input;
                },
                allowScroll: true
            };
        }
    } else if (property.type === "boolean") {
        return {
            Component: SwitchBindingComponent
        };
    } else if (property.type === "date") {
        return {
            Component: DateBindingComponent,
            opener: "calendar",
            fullHeight: true,
            hideOverflow: false,
            allowScroll: false
        };
    } else if (property.type === "reference") {
        if ((property as ReferenceProperty).path) {
            return {
                Component: ReferenceBindingComponent,
                opener: "dialog",
                allowScroll: false
            };
        }
    } else if (property.type === "relation") {
        if ((property as RelationProperty).relation) {
            if ((property as RelationProperty).admin?.widget === "dialog") {
                return {
                    Component: RelationDialogBindingComponent,
                    opener: "dialog",
                    allowScroll: false
                };
            } else if (selected) {
                // Gated on `selected`, like the number and string editors above.
                // This one mounts a live picker against the *target* collection,
                // and the cell is rendered once per visible row: ungated, opening
                // a table with one relation column fired a request — or, on the
                // realtime path, a subscription — per row, for data nobody had
                // asked to see. Unselected cells fall through to PropertyPreview.
                return {
                    Component: RelationSelectorBindingComponent,
                    opener: "dropdown",
                    allowScroll: false
                };
            }
        }
    } else if (property.type === "array") {
        const arrayProperty = (property as ArrayProperty);

        if (!arrayProperty.of && !arrayProperty.oneOf) {
            throw Error("You need to specify an 'of' or 'oneOf' prop (or specify a custom field) in your array property");
        } else if (arrayProperty.of && !Array.isArray(arrayProperty.of)) {
            const ofProp = arrayProperty.of as Property;
            if (ofProp.type === "string" || ofProp.type === "number") {
                if (selected && ofProp.enum) {
                    return {
                        Component: ({ propertyKey, disabled, selected, size, error, validationError, internalValue, updateValue, open, onOpenChange, preview, anchorRef }: TableFieldBindingProps) => (
                            <VirtualTableSelect
                                name={propertyKey}
                                multiple={true}
                                disabled={disabled}
                                focused={selected}
                                small={getPreviewSizeFrom(size) !== "medium"}
                                valueType={ofProp.type}
                                enumValues={ofProp.enum!}
                                error={validationError ?? error}
                                internalValue={internalValue as string | number}
                                updateValue={updateValue}
                                open={open}
                                onOpenChange={onOpenChange}
                                preview={preview}
                                anchorRef={anchorRef}
                            />
                        ),
                        opener: "dropdown"
                    };
                }
            } else if (ofProp.type === "reference") {
                const refOfProp = ofProp as ReferenceProperty;
                if (refOfProp.path) {
                    return {
                        Component: ReferencesBindingComponent,
                        opener: "dialog",
                        allowScroll: false
                    };
                }
            }
        }
    }

    return undefined;
}

// The editors below are drawn at rest too, so each is one component for good.
// Made inside `getTableBindingForProperty`, selecting the cell made another one
// and React replaced the editor: the click that selected a switch fell on an
// element that was gone, and leaving a cell dropped the file still uploading.

/** Stable component for boolean cells. */
function SwitchBindingComponent({ propertyKey, property, error, validationError, disabled, selected, internalValue, updateValue }: TableFieldBindingProps) {
    return (
        <VirtualTableSwitch
            name={property.name ?? propertyKey}
            error={validationError ?? error}
            disabled={disabled}
            focused={selected}
            internalValue={internalValue as boolean}
            updateValue={updateValue}
        />
    );
}

/** Stable component for file cells. */
function StorageBindingComponent({ validationError, error, disabled, selected, openPopup, property, entity, path, internalValue, size, updateValue, propertyKey }: TableFieldBindingProps) {
    return (
        <TableStorageUpload
            error={validationError ?? error}
            disabled={disabled}
            focused={selected}
            selected={selected}
            openPopup={openPopup}
            property={property as StringProperty | ArrayProperty}
            entity={entity}
            path={path}
            value={internalValue as string | string[] | null}
            previewSize={getPreviewSizeFrom(size)}
            updateValue={updateValue}
            propertyKey={propertyKey}
        />
    );
}

/** Stable component for reference cells. */
function ReferenceBindingComponent({ propertyKey, internalValue, updateValue, disabled, size, property, selected, open, onOpenChange }: TableFieldBindingProps) {
    const { path, admin } = property as ReferenceProperty;
    return (
        <TableReferenceField
            name={propertyKey}
            selected={selected}
            open={open}
            onOpenChange={onOpenChange}
            internalValue={internalValue as RowReference}
            updateValue={updateValue}
            disabled={disabled}
            size={size}
            path={path!}
            multiselect={false}
            previewProperties={admin?.previewProperties}
            includeId={admin?.includeId}
            includeRowLink={admin?.includeRowLink}
            fixedFilter={admin?.fixedFilter}
        />
    );
}

/** Stable component for cells with a list of references. */
function ReferencesBindingComponent({ propertyKey, internalValue, updateValue, disabled, size, property, selected, open, onOpenChange }: TableFieldBindingProps) {
    const { path, admin } = (property as ArrayProperty).of as ReferenceProperty;
    return (
        <TableReferenceField
            name={propertyKey}
            selected={selected}
            open={open}
            onOpenChange={onOpenChange}
            disabled={disabled}
            internalValue={internalValue as RowReference[]}
            updateValue={updateValue}
            size={size}
            multiselect={true}
            path={path!}
            previewProperties={admin?.previewProperties}
            fixedFilter={admin?.fixedFilter}
            includeId={admin?.includeId}
            includeRowLink={admin?.includeRowLink}
        />
    );
}

/**
 * Stable component for date cells. The input is always there, at rest too, so
 * a date can be typed into; the cell's opener shows the picker through it.
 */
function DateBindingComponent({ propertyKey, error, validationError, disabled, selected, size, property, internalValue, updateValue, open, onOpenChange }: TableFieldBindingProps) {
    const { locale } = useCustomizationController();
    const inputRef = useRef<HTMLInputElement>(null);

    // The native picker has no open state to report back: showing it is a
    // one-off request, handed straight back as closed. `showPicker` needs the
    // click that asked for it, which is still the current task here.
    useEffect(() => {
        if (!open) return;
        onOpenChange?.(false);
        const input = inputRef.current;
        if (!input) return;
        try {
            input.showPicker();
        } catch {
            input.focus();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    return (
        <VirtualTableDateField
            name={propertyKey}
            error={validationError ?? error}
            disabled={disabled}
            small={getPreviewSizeFrom(size) !== "medium"}
            mode={getDatePropertyMode(property as DateProperty)}
            timezone={getDatePropertyTimezone(property as DateProperty)}
            focused={selected}
            internalValue={internalValue as Date}
            updateValue={updateValue}
            locale={locale}
            pickerButton={onOpenChange === undefined}
            inputRef={inputRef}
        />
    );
}

/** Stable component for relation fields rendered with the dialog widget */
function RelationDialogBindingComponent({ propertyKey, internalValue, updateValue, disabled, size, property, selected, open, onOpenChange }: TableFieldBindingProps) {
    const relProp = property as RelationProperty;
    return (
        <TableRelationField
            name={propertyKey}
            selected={selected}
            open={open}
            onOpenChange={onOpenChange}
            internalValue={internalValue as RowRelation}
            updateValue={updateValue}
            disabled={disabled}
            size={size}
            multiselect={false}
            relation={relProp.relation!}
            previewProperties={relProp.admin?.previewProperties}
            includeId={relProp.admin?.includeId}
            includeRowLink={relProp.admin?.includeRowLink}
            fixedFilter={relProp.admin?.fixedFilter}
        />
    );
}

/** Stable component for relation fields rendered with the inline selector */
function RelationSelectorBindingComponent({ propertyKey, internalValue, updateValue, disabled, property, selected, open, onOpenChange, preview, anchorRef }: TableFieldBindingProps) {
    const relProp = property as RelationProperty;
    return (
        <TableRelationSelectorField
            name={propertyKey}
            internalValue={internalValue as RowRelation}
            updateValue={updateValue}
            disabled={disabled}
            relation={relProp.relation!}
            fixedFilter={relProp.admin?.fixedFilter}
            focused={selected}
            open={open}
            onOpenChange={onOpenChange}
            preview={preview}
            anchorRef={anchorRef}
        />
    );
}
