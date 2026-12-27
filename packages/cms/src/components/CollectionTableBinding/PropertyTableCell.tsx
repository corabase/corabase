import { useCellSelected, createSelectionStore } from "../SelectableTable/SelectionStore";
import type { ArrayProperty, NumberProperty, Property, ReferenceProperty, StringProperty } from "@corabase/cms-types";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deepEqual as equal, shallowEqual } from "fast-equals"

import { RowReference, RowRelation, AdminRow } from "@corabase/cms-types";

import { getTableBindingForProperty } from "./table_bindings";

import { PropertyPreview } from "../../preview";
import { isDocumentProperty } from "../../preview/document_summary";
import { getPreviewSizeFrom } from "../../preview/util";

import type { ZodError, ZodTypeAny } from "zod";
import { applyValueTransforms, CustomFieldValidator, mapPropertyToZod } from "../../form/validation";

import { RowTableCell } from "./internal/EntityTableCell";
import { EntityTableCellActions } from "./internal/EntityTableCellActions";

import { useCellValue } from "./internal/useCellValue";

import { useSelectableTableController } from "../SelectableTable/SelectableTableContext";
import { getRowHeight, useSnackbarController, useTranslation } from "@corabase/app";
import { isDisabled, isReadOnly } from "@corabase/app";
import { RowTableCellOpener } from "./internal/EntityTableCell";
import { TableCellOpenerKind } from "./internal/TableCellOpener";
import { readRenamedProps, type OrOldNames } from "@corabase/cms-types";
import { ROW } from "../../util/old_names";
import { refusalReason } from "../../util/error_reason";

export interface PropertyTableCellProps<T> {
    propertyKey: string;
    columnIndex: number;
    align: "right" | "left" | "center";
    customFieldValidator?: CustomFieldValidator;
    value: T;
    readonly: boolean;
    property: Property;
    height: number;
    width: number;
    /** The record as the admin holds it, `{ id, path, values }`, not the row the server sends. */
    adminRow: AdminRow<any>;
    /** @deprecated Use `adminRow` instead. */
    entity?: AdminRow<any>;
    path: string;
    disabled: boolean;
    enablePopupIcon?: boolean;
    // Sortable props for dnd-kit integration
    sortableNodeRef?: (node: HTMLElement | null) => void;
    sortableStyle?: React.CSSProperties;
    sortableAttributes?: Record<string, any>;
    isDragging?: boolean;
    isDraggable?: boolean;
    frozen?: boolean;
}

/** The rules a value breaks, in their own words: the message of a `ZodError` is its issues as JSON. */
function brokenRules(error: ZodError): Error {
    return new Error(error.issues.map(issue => issue.message).join(" "));
}

/**
 * One validation schema per column: keyed by the property object, the
 * property key and the field validator, and held as long as the property
 * object is (a WeakMap — a collection that changes brings new property objects
 * and so new schemas; nothing outlives the collection it was built for).
 *
 * The row id is deliberately not part of the key: `mapPropertyToZod` only
 * threads `entityId` through to nested properties and reads it nowhere, so the
 * schema built for one row is the schema of every row. It was built per cell
 * — 600 schemas, 15-28 ms, for a 30-row screen of 20 columns. A rule that
 * needs the row would have to read it at validation time, not at build time.
 */
const columnSchemas = new WeakMap<Property, Map<string, Map<CustomFieldValidator | undefined, ZodTypeAny>>>();

function getColumnSchema(property: Property, propertyKey: string, t: (key: string, vars?: Record<string, string | number>) => string, language: string | undefined, customFieldValidator?: CustomFieldValidator): ZodTypeAny {
    // `t` speaks one language, the one it was made for: a schema per language.
    const columnKey = `${language}:${propertyKey}`;
    let byKey = columnSchemas.get(property);
    if (!byKey) {
        byKey = new Map();
        columnSchemas.set(property, byKey);
    }
    let byValidator = byKey.get(columnKey);
    if (!byValidator) {
        byValidator = new Map();
        byKey.set(columnKey, byValidator);
    }
    let schema = byValidator.get(customFieldValidator);
    if (!schema) {
        schema = mapPropertyToZod({
            property,
            customFieldValidator,
            name: propertyKey,
            t
        });
        byValidator.set(customFieldValidator, schema);
    }
    return schema;
}

export const PropertyTableCell = React.memo<OrOldNames<PropertyTableCellProps<any>, typeof ROW>>(
    function PropertyTableCell<T, M extends Record<string, any>>(given: OrOldNames<PropertyTableCellProps<T>, typeof ROW>) {
        const {
            propertyKey,
            customFieldValidator,
            value,
            property,
            align,
            width,
            height,
            path,
            adminRow: entity,
            readonly,
            disabled: disabledProp,
            enablePopupIcon = true,
            sortableNodeRef,
            sortableStyle,
            sortableAttributes,
            isDragging,
            isDraggable,
            frozen
        } = readRenamedProps<PropertyTableCellProps<T>>("PropertyTableCell", given, ROW);

        const {
            onValueChange,
            size,
            selectionStore,
            select,
            setPopupCell
        } = useSelectableTableController();
        const { t, i18n } = useTranslation();

        const dummySelectionStore = useMemo(() => createSelectionStore(), []);
        const activeSelectionStore = selectionStore || dummySelectionStore;
        const selected = useCellSelected(activeSelectionStore, propertyKey, entity.path, entity.id);

        const [error, setError] = useState<Error | undefined>();
        const [validationError, setValidationError] = useState<Error | undefined>();
        const [savedTimestamp, setSavedTimestamp] = useState<number>(0);
        // Whether the user has edited what the cell holds. Only an edited value
        // is judged: a stored value that fails a rule added later is the
        // record's state, not something the user did, and drawing it red on
        // every row as the table renders said otherwise.
        const [edited, setEdited] = useState(false);

        const onValueUpdated = useCallback(() => {
            setSavedTimestamp(Date.now());
        }, []);

        const customField = Boolean(property.admin?.Field);
        const customPreview = Boolean(property.admin?.Preview);
        const readOnlyProperty = isReadOnly(property);
        const disabledTooltip: string | undefined = typeof property.admin?.disabled === "object" ? property.admin?.disabled.disabledMessage : undefined;
        const disabled = readonly || disabledProp || isDisabled(property);

        const validation = useMemo(
            () => getColumnSchema(property, propertyKey, t, i18n?.language, customFieldValidator),
            [property, propertyKey, t, i18n?.language, customFieldValidator]);

        // A cell scrolled out of the table is gone, and an edit left behind in
        // it can still be refused: with no cell to turn red, a snackbar says so.
        const snackbarController = useSnackbarController();
        const gone = useRef(false);
        useEffect(() => {
            gone.current = false;
            return () => { gone.current = true; };
        }, []);
        const reportUnsaved = (reason: string) => snackbarController.open({
            type: "error",
            title: t("error_saving_entity"),
            message: `${property.name ?? propertyKey}: ${reason}`
        });

        const onFollow = useCallback(() => {
            setValidationError(undefined);
            setEdited(false);
            onValueUpdated();
        }, [onValueUpdated]);
        const { internalValue, updatedElsewhere, isCurrent, onTyping, edit, hold, cancel, startWrite } = useCellValue({
            value,
            selected,
            onFollow,
            onLeave: (typed) => void saveValues(typed)
        });

        // What a save writes: the value with the string transforms the
        // property declares (`trim`, `lowercase`, `uppercase`) applied, as the
        // form writes it. Validation judges the same transformed value.
        const toWrittenValue = useCallback((typed: unknown): unknown =>
            applyValueTransforms({ value: typed }, { value: property }).value, [property]);

        // Escape writes back what a pause has saved over. A text the column
        // would write otherwise, and a time stored to the microsecond and read
        // to the millisecond, cannot be: they are saved over as the cell is left.
        const canBePutBack = (stored: unknown): boolean => stored instanceof Date
            ? property.type === "date" && property.columnType === "date"
            : toWrittenValue(stored) === stored;

        const saveValues = async (typed: unknown) => {
            const written = toWrittenValue(typed);
            if (isCurrent(typed) || isCurrent(written)) {
                // Put back as it is stored: the refusal was of what is gone.
                setError(undefined);
                return;
            }
            const write = startWrite(typed, written);
            const result = await validation.safeParseAsync(typed);
            if (!result.success) {
                write.failed();
                setValidationError(brokenRules(result.error));
                if (gone.current) reportUnsaved(brokenRules(result.error).message);
                return;
            }
            setValidationError(undefined);
            await send(written, write);
        };

        const send = async (written: unknown, write: ReturnType<typeof startWrite>) => {
            let stored: unknown;
            // A refused save both calls `setError` and rejects.
            let told = false;
            const fail = (e: Error) => {
                const reason = refusalReason(e, { [propertyKey]: property }, t);
                setError(reason === e.message ? e : new Error(reason, { cause: e }));
                if (gone.current && !told) reportUnsaved(reason);
                told = true;
            };
            try {
                await onValueChange?.({
                    value: written,
                    propertyKey,
                    setError: (e) => e ? fail(e) : setError(undefined),
                    onValueUpdated: (saved) => {
                        stored = saved;
                        onValueUpdated();
                    },
                    data: entity
                });
                write.landed(stored);
            } catch (e: unknown) {
                write.failed();
                console.error("onValueChange error", e);
                fail(e instanceof Error ? e : new Error(String(e)));
            }
        };

        // What the cell holds, judged by its column's schema — the only two
        // things the result depends on. It also re-ran for every new row
        // object a realtime frame brought, changed or not. Only once edited.
        useEffect(() => {
            if (!edited) return;
            let current = true;
            validation
                .safeParseAsync(internalValue)
                .then((result) => {
                    if (!current) return;
                    if (result.success) {
                        setValidationError(undefined);
                    } else {
                        setValidationError(brokenRules(result.error));
                    }
                });
            return () => { current = false; };
        }, [edited, internalValue, validation]);

        // Saves the row at once, so only an edit may call it. The table shows
        // what is stored: a disabled property's `clearOnDisabled` belongs to
        // the form, whose values are written only when the user saves.
        const updateValue = (newValue: unknown) => {
            const typed = newValue === undefined ? null : newValue;
            setEdited(true);
            if (!gone.current && hold(typed, canBePutBack)) return;
            edit(typed);
            void saveValues(typed);
        };

        // What was stored goes back as it was, whatever the column's rules say of it.
        const cancelEdit = () => {
            const before = cancel();
            setEdited(false);
            setValidationError(undefined);
            setError(undefined);
            if (before && !isCurrent(before.value)) void send(before.value, startWrite(before.value, before.value));
        };

        const onSelect = useCallback((cellRect: DOMRect | undefined) => {
            if (!cellRect) {
                select(undefined);
            } else {
                select({
                    width,
                    height,
                    entityPath: entity.path,
                    id: String(entity.id),
                    cellRect,
                    propertyKey: propertyKey as Extract<keyof M, string>
                });
            }
        }, [entity, height, propertyKey, select, width]);

        const openPopup = (cellRect: DOMRect | undefined) => {
            if (!setPopupCell)
                return;
            if (!cellRect) {
                setPopupCell(undefined);
            } else {
                setPopupCell({
                    width,
                    height,
                    entityPath: entity.path,
                    id: String(entity.id),
                    cellRect,
                    propertyKey: propertyKey as Extract<keyof M, string>
                });
            }
        };

        // `getTableBindingForProperty` builds its `Component` as a fresh inline
        // arrow function on every call. Calling it during render therefore gave
        // React a new component *type* each pass, so the cell was unmounted and
        // remounted instead of updated — which is why a BooleanSwitch in the
        // table never animated (a replaced element cannot run a CSS transition)
        // and why every cell re-created its subtree on unrelated renders.
        const tableBinding = useMemo(
            () => getTableBindingForProperty(property, selected),
            [property, selected]);

        // The editor the cell opens, whether or not it is mounted yet. A picker
        // is only mounted once its cell is selected (see table_bindings), but
        // the opener that reveals it is there from rest.
        const editorBinding = useMemo(
            () => getTableBindingForProperty(property, true),
            [property]);

        // Whether the cell's floating editor is open: the dropdown, the picker
        // dialog, the date picker. Held here rather than inside the editor so
        // the opener can open it in the same click that selects the cell —
        // before the editor exists.
        const [editorOpen, setEditorOpen] = useState(false);
        useEffect(() => {
            if (!selected) setEditorOpen(false);
        }, [selected]);

        // What a floating editor is positioned against: the cell, not the
        // editor's own trigger, which the cell may clip.
        const cellRef = useRef<HTMLDivElement>(null);

        // A JSON document is one line in a cell: its top-level keys, not the
        // tree. The tree is a wall a row cannot hold; the cell's expand opener
        // and the record show the whole value.
        const compactDocument = isDocumentProperty(property) || undefined;

        // What the cell shows at rest. A picker renders the same node as its
        // trigger, so selecting the cell changes its frame and nothing else.
        const preview = <PropertyPreview width={width}
            height={height}
            propertyKey={propertyKey as string}
            value={internalValue}
            property={property}
            size={getPreviewSizeFrom(size)}
            compact={compactDocument}
        />;

        let openerKind: TableCellOpenerKind | undefined;
        if (!disabled && !readOnlyProperty) {
            if (!customField && editorBinding)
                openerKind = editorBinding.opener;
            else if (enablePopupIcon && setPopupCell)
                openerKind = "expand";
        }

        const onOpenerToggleRef = useRef<(open: boolean, cellRect: DOMRect | undefined) => void>(() => undefined);
        onOpenerToggleRef.current = (open, cellRect) => {
            if (openerKind === "expand") {
                if (open) openPopup(cellRect);
            } else {
                setEditorOpen(open);
            }
        };
        // Stable: `RowTableCell` compares its props field by field and would
        // otherwise hold on to the first one it was given.
        const onOpenerToggle = useCallback((open: boolean, cellRect: DOMRect | undefined) =>
            onOpenerToggleRef.current(open, cellRect), []);

        const opener: RowTableCellOpener | undefined = openerKind
            ? {
                kind: openerKind,
                open: editorOpen,
                // A dropdown's own trigger takes the focus, and Enter opens it.
                // The rest have no trigger in the cell; the opener stands in.
                focusOnSelect: openerKind !== "dropdown",
                label: openerKind === "expand"
                    ? t("expand")
                    : t("edit_name", { name: property.name ?? propertyKey }),
                onToggle: onOpenerToggle
            }
            : undefined;

        const onInput = (event: React.FormEvent<HTMLDivElement>) => {
            // Not the search box of a dropdown, which is drawn outside the cell.
            if (event.target instanceof Node && event.currentTarget.contains(event.target)) onTyping();
        };

        const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
            // An input method's Escape drops the characters it was offering.
            if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
            // The same: Escape in a list a cell opened closes the list.
            if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
            // The message under the cell takes the key too, like every tooltip that
            // is open does. It stays for as long as the cell is edited, so the
            // cell could be neither cancelled nor left.
            const taken = event.defaultPrevented;
            if (taken && !validationError && !error && !updatedElsewhere) return;
            cancelEdit();
            if (taken) select(undefined);
        };

        let innerComponent: React.ReactNode | undefined;
        let allowScroll = false;
        let showExpandIcon = false;
        let hideOverflow = true;
        let removePadding = false;
        let fullHeight = false;
        let includeActions = true;
        const showError = !disabled && error;

        if (readonly || readOnlyProperty) {
            return <RowTableCell
                size={size}
                width={width}
                savedTimestamp={savedTimestamp}
                key={`${propertyKey}_${entity.path}_${entity.id}`}
                value={internalValue}
                align={align ?? "left"}
                fullHeight={false}
                disabledTooltip={disabledTooltip ?? (readOnlyProperty ? t("read_only") : undefined)}
                disabled={true}
                sortableNodeRef={sortableNodeRef}
                sortableStyle={sortableStyle}
                sortableAttributes={sortableAttributes}
                isDragging={isDragging}
                isDraggable={isDraggable}
                frozen={frozen}>
                <PropertyPreview
                    width={width}
                    height={getRowHeight(size)}
                    propertyKey={propertyKey}
                    property={property}
                    value={internalValue}
                    size={getPreviewSizeFrom(size)}
                    compact={compactDocument}
                />
            </RowTableCell>;
        }

        if (!customField && (!customPreview || selected)) {
            if (tableBinding) {
                const Component = tableBinding.Component;
                innerComponent = <Component
                    propertyKey={propertyKey}
                    property={property}
                    internalValue={internalValue}
                    updateValue={updateValue}
                    error={error}
                    validationError={validationError}
                    disabled={disabled}
                    selected={selected}
                    size={size}
                    align={align}
                    entity={entity}
                    path={path}
                    openPopup={setPopupCell ? openPopup : undefined}
                    open={editorOpen}
                    onOpenChange={setEditorOpen}
                    preview={preview}
                    anchorRef={cellRef}
                />;
                // `contents`: listeners, and no box. What is typed is reported
                // when the typing pauses; the cell has to know before that.
                innerComponent = <div className="contents" onInput={onInput} onKeyDown={onKeyDown}>{innerComponent}</div>;

                allowScroll = tableBinding.allowScroll ?? false;
                includeActions = tableBinding.includeActions ?? true;
                showExpandIcon = tableBinding.showExpandIcon ?? false;
                fullHeight = tableBinding.fullHeight ?? false;
                removePadding = tableBinding.removePadding ?? false;
                if (tableBinding.hideOverflow !== undefined) hideOverflow = tableBinding.hideOverflow;
            }
        }

        if (!innerComponent) {
            allowScroll = false;
            innerComponent = preview;
        }

        return (
            <RowTableCell
                key={`cell_${propertyKey}_${entity.path}_${entity.id}`}
                label={property.name ?? propertyKey}
                size={size}
                width={width}
                onSelect={onSelect}
                selected={selected}
                disabled={disabled || readOnlyProperty}
                disabledTooltip={disabledTooltip ?? t("disabled")}
                removePadding={removePadding}
                fullHeight={fullHeight}
                savedTimestamp={savedTimestamp}
                error={validationError ?? error}
                notice={updatedElsewhere ? t("value_updated_elsewhere") : undefined}
                align={align}
                allowScroll={allowScroll}
                showExpandIcon={showExpandIcon}
                value={internalValue}
                hideOverflow={hideOverflow}
                opener={opener}
                cellRef={cellRef}
                sortableNodeRef={sortableNodeRef}
                sortableStyle={sortableStyle}
                sortableAttributes={sortableAttributes}
                isDragging={isDragging}
                isDraggable={isDraggable}
                frozen={frozen}
                actions={includeActions && <EntityTableCellActions
                    showError={showError}
                    disabled={disabled}
                    showExpandIcon={showExpandIcon}
                    selected={selected}
                    openPopup={!disabled ? openPopup : undefined}/>}
            >

                {innerComponent}

            </RowTableCell>
        );

    },
    areEqual) as React.FunctionComponent<PropertyTableCellProps<any>>;

// The row is compared as well as the cell's own value: a save is built from
// `entity.values` — a key inside a map is written as the whole map — and hands
// them to `beforeSave` as the previous values, so a cell must not hold on to a
// row that has since changed in another column or in a sibling key.
//
// Every prop is compared. Leaving `readonly`, `disabled` and `enablePopupIcon`
// out meant switching inline editing off, or a permission changing, did not
// reach a cell already drawn until its row changed.
function areEqual(prevGiven: OrOldNames<PropertyTableCellProps<any>, typeof ROW>, nextGiven: OrOldNames<PropertyTableCellProps<any>, typeof ROW>) {
    const prevProps = readRenamedProps<PropertyTableCellProps<any>>("PropertyTableCell", prevGiven, ROW);
    const nextProps = readRenamedProps<PropertyTableCellProps<any>>("PropertyTableCell", nextGiven, ROW);
    return prevProps.height === nextProps.height &&
        prevProps.propertyKey === nextProps.propertyKey &&
        prevProps.columnIndex === nextProps.columnIndex &&
        prevProps.align === nextProps.align &&
        prevProps.width === nextProps.width &&
        prevProps.readonly === nextProps.readonly &&
        prevProps.disabled === nextProps.disabled &&
        prevProps.enablePopupIcon === nextProps.enablePopupIcon &&
        prevProps.customFieldValidator === nextProps.customFieldValidator &&
        prevProps.path === nextProps.path &&
        equal(prevProps.property, nextProps.property) &&
        equal(prevProps.value, nextProps.value) &&
        prevProps.adminRow.id === nextProps.adminRow.id &&
        prevProps.adminRow.path === nextProps.adminRow.path &&
        (prevProps.adminRow === nextProps.adminRow || equal(prevProps.adminRow.values, nextProps.adminRow.values)) &&
        prevProps.isDragging === nextProps.isDragging &&
        prevProps.isDraggable === nextProps.isDraggable &&
        prevProps.frozen === nextProps.frozen &&
        prevProps.sortableNodeRef === nextProps.sortableNodeRef &&
        shallowEqual(prevProps.sortableStyle ?? NO_STYLE, nextProps.sortableStyle ?? NO_STYLE) &&
        shallowEqual(prevProps.sortableAttributes ?? NO_ATTRIBUTES, nextProps.sortableAttributes ?? NO_ATTRIBUTES)
        ;
}

const NO_STYLE: React.CSSProperties = {};
const NO_ATTRIBUTES: Record<string, unknown> = {};
