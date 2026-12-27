import { hasRowId } from "../../../../util/identity";

import type { FormContext, PropertyFieldBindingProps } from "../../../../types/fields";
import React, { useCallback, useEffect, useLayoutEffect, useState } from "react";

import { deepEqual as equal } from "fast-equals";

import { Button, DialogActions, IconButton, Portal, Typography, XIcon } from "@corabase/ui";

import { AdminRow, RowValues } from "@corabase/cms-types";
import { PluginProviderStack, useSnackbarController, useTranslation } from "@corabase/app";
import { Formex, FormexController, getIn, useCreateFormex } from "@corabase/forms";
import { useDraggable } from "./useDraggable";
import { applyValueTransforms, CustomFieldValidator, getEntitySchema } from "../../../../form/validation";
import { cellValidationProperties } from "../../../../form/resolve_cell_property";
import { useWindowSize } from "./useWindowSize";
import { refusalReason } from "../../../../util/error_reason";
import { trackUnsavedWrite } from "../../../../util/unsaved_writes";
import { getPropertyInPath } from "../../../../util/property_utils";
import { PropertyFieldBinding, zodToFormErrors } from "../../../../form";
import { useAuthController, useCustomizationController, useData, useCorabaseContext } from "@corabase/app";
import type { OnCellValueChangeParams } from "@corabase/app";
import { isDisabled, isReadOnly } from "@corabase/app";
import type { AdminCollection, Properties, Property } from "@corabase/cms-types";
import { rowOfAdminRow } from "@corabase/app";

/** How far the close button stands out of the popup's top right corner, in pixels. */
const CLOSE_BUTTON_OUTSIDE = 14;

interface PopupFormFieldProps<M extends Record<string, unknown>> {
    customFieldValidator?: CustomFieldValidator;
    path: string;
    entityId: string | number;
    tableKey: string;
    // A column, or a key inside one (`address.street`, `tags[1]`): the popup
    // edits the value at that path, as the table cell it opened from does.
    propertyKey?: Extract<keyof M, string> | (string & {});
    // `AdminCollection<M>`, not `<any>`: the admin block's key-shaped fields
    // (titleProperty, sort, propertiesOrder) are typed against M, and
    // `AdminCollection<any>` collapses them to `string` — which then fails to
    // flow into the `FormContext<M>` built below.
    collection?: AdminCollection<M>;
    cellRect?: DOMRect;
    open: boolean;
    onClose: () => void;
    container: HTMLElement | null;
    /**
     * Callback when the value of a cell has been edited
     * @param params
     */
    onCellValueChange?: (params: OnCellValueChangeParams<any, any>) => Promise<void> | void;
    /**
     * Ends when the row's cells on their way are stored. The popup saves the
     * whole column: read before that, the row lacks them, and Save undid them.
     */
    whenStored?: (rowId: string | number) => Promise<void>;
}

export function PopupFormField<M extends Record<string, unknown>>(props: PopupFormFieldProps<M>) {
    if (!props.open) return null;
    return <PopupFormFieldLoading {...props}/>;

}

export function PopupFormFieldLoading<M extends Record<string, unknown>>({
    tableKey,
    entityId,
    customFieldValidator,
    propertyKey,
    collection: inputCollection,
    path,
    cellRect,
    open,
    onClose,
    onCellValueChange,
    whenStored,
    container
}: PopupFormFieldProps<M>) {
    const dataClient = useData();
    const { t } = useTranslation();
    const snackbarController = useSnackbarController();
    const [entity, setEntity] = useState<AdminRow<M> | undefined>(undefined);
    // The row could not be read, or is gone: nothing opened, and nothing said why.
    const giveUpRef = React.useRef<(title: string, message?: string) => void>(() => undefined);
    giveUpRef.current = (title, message) => {
        snackbarController.open({ type: "error", title, message });
        onClose();
    };
    useEffect(() => {
        if (!hasRowId(entityId) || !inputCollection) return undefined;
        let current = true;
        const read = async () => {
            await whenStored?.(entityId);
            return dataClient.table(path).findById(entityId);
        };
        read().then((result) => {
            if (!current) return;
            if (result) setEntity(result as AdminRow<M>);
            else giveUpRef.current(t("entity_not_found"), t("entity_not_found_body"));
        }).catch((e: unknown) => {
            if (current) giveUpRef.current(t("error_loading_data"), e instanceof Error ? e.message : String(e));
        });
        return () => { current = false; };
    }, [entityId, inputCollection, dataClient, path, t, whenStored]);

    if (!entity) return null;
    return <PopupFormFieldInternal {...{
        tableKey,
        entityId,
        customFieldValidator,
        propertyKey,
        collection: inputCollection,
        path,
        cellRect,
        open,
        onClose,
        onCellValueChange,
        container
    }} entity={entity}/>;
}

export function PopupFormFieldInternal<M extends Record<string, unknown>>({
    tableKey,
    entityId,
    customFieldValidator,
    propertyKey,
    collection,
    path,
    cellRect,
    open,
    onClose,
    onCellValueChange,
    container,
    entity
}: PopupFormFieldProps<M> & {
    entity?: AdminRow<M>
}) {
    const { t } = useTranslation();

    const corabaseContext = useCorabaseContext();
    const authController = useAuthController();
    const customizationController = useCustomizationController();

    const snackbarController = useSnackbarController();

    // Closed while its save is on the way, the popup is not there to say that
    // it was refused, and the one open by then is another cell's.
    const closed = React.useRef(false);
    useEffect(() => {
        closed.current = false;
        return () => { closed.current = true; };
    }, []);

    const [savingError, setSavingError] = React.useState<any>();
    const [popupLocation, setPopupLocation] = useState<{
        x: number,
        y: number
    }>();

    const windowSize = useWindowSize();

    const draggableRef = React.useRef<HTMLDivElement>(null);
    const innerRef = React.useRef<HTMLDivElement>(null);

    const initialPositionSet = React.useRef<boolean>(false);

    const getInitialLocation = useCallback(() => {
        if (!cellRect) throw Error("getInitialLocation error");

        return {
            x: cellRect.left < windowSize.width - cellRect.right
                ? cellRect.x + cellRect.width / 2
                : cellRect.x - cellRect.width / 2,
            y: cellRect.top < windowSize.height - cellRect.bottom
                ? cellRect.y + cellRect.height / 2
                : cellRect.y - cellRect.height / 2
        };
    }, [cellRect, windowSize.height, windowSize.width]);

    const normalizePosition = useCallback((
        pos: { x: number, y: number },
        draggableBoundingRect: DOMRect,
        currentWindowSize: { width: number, height: number }
    ) => {
        if (!draggableBoundingRect || draggableBoundingRect.width === 0 || draggableBoundingRect.height === 0) {
            return pos;
        }
        return {
            x: Math.max(0, Math.min(pos.x, currentWindowSize.width - draggableBoundingRect.width - CLOSE_BUTTON_OUTSIDE)),
            y: Math.max(CLOSE_BUTTON_OUTSIDE, Math.min(pos.y, currentWindowSize.height - draggableBoundingRect.height))
        };
    }, []);

    const updatePopupLocation = useCallback((newPositionCandidate?: {
        x: number,
        y: number
    }) => {
        const draggableBoundingRect = draggableRef.current?.getBoundingClientRect();
        if (!cellRect || !draggableBoundingRect || draggableBoundingRect.width === 0 || draggableBoundingRect.height === 0) {
            return;
        }
        const basePosition = newPositionCandidate ?? getInitialLocation();
        const newNormalizedPosition = normalizePosition(basePosition, draggableBoundingRect, windowSize);

        if (!popupLocation || newNormalizedPosition.x !== popupLocation.x || newNormalizedPosition.y !== popupLocation.y) {
            setPopupLocation(newNormalizedPosition);
        }
    }, [cellRect, getInitialLocation, normalizePosition, popupLocation, windowSize]);

    useDraggable({
        containerRef: draggableRef,
        innerRef,
        x: popupLocation?.x,
        y: popupLocation?.y,
        onMove: updatePopupLocation
    });

    useEffect(
        () => {
            initialPositionSet.current = false;
        },
        [propertyKey, entity]
    );

    useLayoutEffect(
        () => {
            if (!cellRect || initialPositionSet.current) return;
            // Ensure draggableRef is available and has dimensions before initial positioning
            const draggableBoundingRect = draggableRef.current?.getBoundingClientRect();
            if (!draggableBoundingRect || draggableBoundingRect.width === 0 || draggableBoundingRect.height === 0) {
                // If not ready, perhaps wait or log. For now, just return.
                // This might need a retry mechanism or ensure content is rendered first.
                return;
            }
            updatePopupLocation();
            initialPositionSet.current = true;
        },
        [cellRect, updatePopupLocation] // Removed initialPositionSet.current from deps as it's a ref
    );

    useLayoutEffect(
        () => {
            updatePopupLocation(popupLocation);
        },
        [windowSize, cellRect, updatePopupLocation, popupLocation]
    );

    // Built per validation, from the properties resolved against the values
    // the popup holds: a `conditions` rule or a `dynamicProps` validation
    // depends on them, as it does in the record form.
    const validationSchemaFor = (values: Partial<M>) => {
        if (!collection || !hasRowId(entityId) || !propertyKey) return undefined;
        return getEntitySchema(
            entityId,
            cellValidationProperties<M>(collection.properties, propertyKey as string, values, entity?.values, entityId, {
                path,
                authController,
                propertyConfigs: customizationController.propertyConfigs
            }),
            customFieldValidator,
            t);
    };

    const adaptResize = useCallback(() => {
        // When the popup resizes, we want to re-evaluate its position
        // based on its current location and new dimensions.
        return updatePopupLocation(popupLocation);
    }, [popupLocation, updatePopupLocation]);

    // Setup ResizeObserver
    useEffect(() => {
        const element = draggableRef.current;
        if (!element) return;

        const observer = new ResizeObserver(() => {
            adaptResize();
        });

        observer.observe(element);

        return () => {
            observer.unobserve(element);
            observer.disconnect();
        };
    }, [adaptResize, draggableRef]);

    // What is stored: as it was opened, or as this popup saved it since.
    const stored = React.useRef<Partial<M> | undefined>(entity?.values);
    const saveValue = async (values: M) => {
        setSavingError(null);
        if (collection && entity && onCellValueChange && propertyKey) {
            // Saved as it was opened: nothing is written. What the panel holds
            // can be less than what is stored (a long number, microseconds).
            if (equal(getIn(values, propertyKey as string), getIn(stored.current ?? {}, propertyKey as string))) return;
            // Written the way the form writes it: with the string transforms
            // the properties declare (`trim`, `lowercase`, `uppercase`) applied.
            const writtenValues = applyValueTransforms(values, collection.properties);
            return onCellValueChange({
                // By path: a spread map's child is `address.street`, which is
                // nested in the form values, not a key of them.
                value: getIn(writtenValues, propertyKey as string),
                propertyKey: propertyKey as string,
                data: entity,
                setError: setSavingError,
                onValueUpdated: () => {
                }
            });
        }
        return Promise.resolve();
    };

    const formex = useCreateFormex<M>({
        initialValues: (entity?.values ?? {}) as RowValues<M>,
        validation: async (values) => {
            const validationSchema = validationSchemaFor(values);
            if (!validationSchema) return {};
            const result = await validationSchema.safeParseAsync(values);
            if (result.success) return {};
            return zodToFormErrors(result.error) as Record<string, string>;
        },
        validateOnInitialRender: true,
        onSubmit: (values) => {
            const answered = trackUnsavedWrite();
            return saveValue(values)
                .then(() => {
                    stored.current = values;
                    if (closed.current) return;
                    // What was typed while it was being stored is still to be
                    // saved: the popup stays, with it.
                    const current = formexRef.current.values;
                    formex.resetForm({ values });
                    if (!equal(current, values)) formex.setValues(current);
                    else onClose();
                })
                .catch((e: unknown) => {
                    const error = e instanceof Error ? e : new Error(String(e));
                    if (!closed.current) {
                        setSavingError(error);
                        return;
                    }
                    const saved = propertyKey && getPropertyInPath(collection?.properties ?? {} as Properties, propertyKey as string);
                    snackbarController.open({
                        type: "error",
                        title: t("error_saving_entity"),
                        message: `${saved?.name ?? propertyKey}: ${refusalReason(error, collection?.properties, t)}`
                    });
                })
                .finally(answered);
        }
    });
    const formexRef = React.useRef(formex);
    formexRef.current = formex;

    const {
        values,
        isSubmitting,
        setFieldValue,
        handleSubmit
    } = formex;

    const { dirty } = formex;
    useEffect(() => dirty ? trackUnsavedWrite() : undefined, [dirty]);

    const disabled = isSubmitting;

    const formContext: FormContext<M> = {
        collection: collection,
        id: entityId,
        row: entity ? rowOfAdminRow(entity, collection) : undefined,
        values,
        path,
        setFieldValue,
        save: saveValue,
        submit: handleSubmit,
        formex,
        status: "existing",
        openRowMode: "side_panel",
        disabled: false
    };

    const property: Property | undefined = propertyKey && getPropertyInPath(collection?.properties ?? {} as Properties, propertyKey as string);
    const fieldProps: PropertyFieldBindingProps<M> | undefined = propertyKey && property
        ? {
            propertyKey: propertyKey as string,
            disabled: isReadOnly(property) || isDisabled(property),
            property,
            includeDescription: false,
            underlyingValueHasChanged: false,
            context: formContext,
            partOfArray: false,
            minimalistView: true,
            autoFocus: open
        }
        : undefined;

    let internalForm = <>
        <div
            key={`popup_form_${tableKey}_${entityId}_${propertyKey}`}
            className="w-[700px] max-w-full max-h-[85vh]">
            <form
                onSubmit={handleSubmit}
                noValidate>

                <div
                    className="mb-1 p-4 flex flex-col relative">
                    <div
                        ref={innerRef}
                        className="cursor-auto"
                        style={{ cursor: "auto !important" }}>
                        {fieldProps &&
                            <PropertyFieldBinding {...fieldProps}/>}
                    </div>
                </div>

                <DialogActions>
                    <Button
                        variant="filled"
                        color="primary"
                        type="submit"
                        disabled={disabled}
                    >
                        {t("save")}
                    </Button>
                </DialogActions>

            </form>

        </div>

    </>;

    const plugins = customizationController.plugins;
    if (plugins && plugins.length > 0) {
        internalForm = (
            <PluginProviderStack
                plugins={plugins}
                scope="form"
                scopeProps={{
                    status: "existing",
                    path,
                    collection,
                    entity,
                    context: corabaseContext,
                    currentEntityId: entityId,
                    formContext
                }}>
                {internalForm}
            </PluginProviderStack>
        );
    }
    const form = <div
        className={`text-surface-900 dark:text-white overflow-auto rounded-xs rounded-md bg-surface-card ${!open ? "hidden" : ""} cursor-grab max-w-[100vw]`}>

        {internalForm}

        {savingError &&
            <Typography color={"error"}>
                {refusalReason(savingError, collection?.properties, t)}
            </Typography>
        }
    </div>;

    const draggable = (
        <div
            key={`draggable_${propertyKey as string}_${entityId}_${open}`}
            style={{
                boxShadow: "0 0 0 2px rgba(128,128,128,0.2)"
            }}
            className={`inline-block fixed z-20 shadow-outline rounded-md bg-surface-card ${!open ? "invisible" : "visible"
                } cursor-grab overflow-visible`}
            ref={draggableRef}>

            {/* ElementResizeListener removed from here */}

            <div
                className="overflow-hidden">

                {form}

                <div
                    className="absolute -top-3.5 -right-3.5 bg-surface-500 rounded-full"
                    style={{
                        width: "32px",
                        height: "32px"
                    }}>
                    <IconButton aria-label={t("close")}
                        size={"small"}
                        onClick={(event) => {
                            event.stopPropagation();
                            onClose();
                        }}>
                        <XIcon className="text-white"/>
                    </IconButton>
                </div>
            </div>

        </div>
    );

    return (
        <Portal.Root asChild
            container={container}>
            <Formex value={formex as FormexController<Record<string, unknown>>}>
                {draggable}
            </Formex>
        </Portal.Root>
    );

}
