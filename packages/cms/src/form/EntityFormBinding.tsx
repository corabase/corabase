
import type { PluginFormActionProps, AdminCollection } from "@corabase/cms-types";
import { hasRowId } from "../util/identity";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { RowStatus } from "@corabase/types";
import { AnalyticsEvent, AdminRow, RowValues } from "@corabase/cms-types";
import type { AdminRowFormProps, OnSavedParams } from "../types/components/EntityFormProps";
import type { RowFormActionsProps } from "../types/components/EntityFormActionsProps";

import { getLocalChangesBackup } from "@corabase/app";

import {
    saveRowWithCallbacks,
    useAuthController,
    useCustomizationController,
    useData,
    useSnackbarController,
    useTranslation,
    useSlot
} from "@corabase/app";
import { FormexController } from "@corabase/forms";
import { useAnalyticsController } from "@corabase/app";

import {
    getRowFromCache,
    removeRowFromCache,
    removeRowFromMemoryCache,
    saveRowToCache
} from "@corabase/app";

import { useCollectionRegistryController } from "../hooks/navigation/contexts/CollectionRegistryContext";
import { useSidePanel } from "../hooks/useSidePanel";
import { useAdminContext } from "../hooks/useAdminContext";
import { AdminRowForm } from "./EntityForm";
import { refusalReason } from "../util/error_reason";
import { adminRowOfRow, idOfRow, rowOfAdminRow } from "@corabase/app";
import {
    getInitialRowValues,
    getParentLinkValues,
    getTouchedPropertyValues,
    getUnappliedLocalChanges,
    overlayEdit
} from "./form_utils";
import { readRenamedProps, type GivenSlotProps } from "@corabase/cms-types";

/** The names its props had before. */
const ROW_FORM = { parentEntityIds: "parentRowIds", EntityFormActionsComponent: "RowFormActionsComponent" } as const;

/**
 * Props for the admin-connected RowFormBinding wrapper.
 * Extends AdminRowFormProps — you can pass all the same props as AdminRowForm,
 * but the binding provides admin context (save, caching, analytics, plugin slots)
 * automatically.
 */
export type RowFormBindingProps<M extends Record<string, unknown>> = Omit<AdminRowFormProps<M>,
    | "onSubmit"
    | "onValuesChangeDeferred"
    | "onReset"
    | "uniqueFieldValidator"
    | "lockedPropertyKeys"
    | "beforeFields"
    | "afterFields"
    | "pluginActions"
    | "computedInitialValues"
    | "hasLocalChanges"
    | "localChangesData"
    | "manualApplyLocalChanges"
    | "localChangesCacheKey"
    | "onClearLocalChanges"
>;

/**
 * admin-connected wrapper around AdminRowForm.
 *
 * Provides all backend concerns that the headless AdminRowForm delegates via callbacks:
 * - Save via the data layer (`saveRowWithCallbacks`)
 * - Unique field validation via the data layer
 * - Entity caching (local changes backup/restore)
 * - Plugin slots (form.before, form.after, form.actions)
 * - Snackbar notifications on save success/error
 * - Analytics events
 * - Navigation via side entity controller
 *
 * Use this component inside the admin (`<CorabaseShell>`).
 * For headless usage outside the admin, use `AdminRowForm` directly.
 *
 * @group Components
 */
export function RowFormBinding<M extends Record<string, unknown>>(given: RowFormBindingProps<M>) {
    const {
        path,
        id: entityIdProp,
        collection,
        row,
        initialStatus,
        onSaved,
        onValuesModified,
        onRowChange,
        onStatusChange,
        openRowMode = "full_screen",
        navigateBack: navigateBackProp,
        initialDirtyValues,
        ...restProps
    } = readRenamedProps<RowFormBindingProps<M>>("RowFormBinding", given, ROW_FORM);

    const { t } = useTranslation();
    const sidePanelController = useSidePanel();
    const collectionRegistryController = useCollectionRegistryController();
    const authController = useAuthController();
    const dataClient = useData();
    const snackbarController = useSnackbarController();
    const customizationController = useCustomizationController();
    const context = useAdminContext();
    const analyticsController = useAnalyticsController();

    const [status, setStatus] = useState<RowStatus>(initialStatus);
    // The record the row stands for: the admin's own, where the row came from
    // it — its version kept, so a save is refused over a newer one.
    const entity = useMemo(() => row
        ? adminRowOfRow(row, entityIdProp ?? idOfRow(row, collection) ?? "", path, collection) as AdminRow<M>
        : undefined, [row, entityIdProp, path, collection]);
    // The record this form saved, until the `row` prop names it, or a later
    // one than the one it named by then (`over`): a caller that does not hand a
    // created one back would leave an "existing" form with nothing behind it,
    // and a second save made against the version before the first is refused.
    const [saved, setSaved] = useState<{ record: AdminRow<M>, over: AdminRow<M> | undefined } | undefined>(undefined);
    const currentEntity = saved && status === "existing" && (!entity || entity === saved.over) ? saved.record : entity;
    const entityRef = useRef(entity);
    entityRef.current = entity;
    // A new record given an id is created under it — a settings record kept
    // at a known key, a profile keyed by its user. Where the collection
    // declares its key property, the id is that property's value, set and
    // locked; where it declares none, it is the id the record is created with.
    // A copy never keeps the id: it is the original's.
    const idKeyValues = useMemo(
        () => newRecordIdValues(collection, status, entityIdProp),
        [collection, status, entityIdProp]);
    const [entityId, setEntityId] = useState<string | number | undefined>(() => {
        if (status === "copy") return undefined;
        if (status === "new") return Object.keys(idKeyValues).length > 0 ? undefined : entityIdProp;
        return entityIdProp;
    });

    // A record created under `parent/{id}/{relation}` belongs to that parent:
    // the server stamps the link on the create, so the form opens with it set
    // and does not offer it for editing. See `getParentLinkValues`.
    //
    // Keyed on the two callbacks rather than the controller. The controller is
    // a new object whenever its provider renders, which would hand the form a
    // new baseline each time.
    const { getCollection, getParentEntityIds } = collectionRegistryController;
    const parentLinkValues = useMemo(
        () => status === "new" || status === "copy"
            ? { ...getParentLinkValues({ getCollection, getParentEntityIds }, path, collection), ...idKeyValues }
            : {},
        [getCollection, getParentEntityIds, path, collection, status, idKeyValues]
    );
    const lockedPropertyKeys = useMemo(() => Object.keys(parentLinkValues), [parentLinkValues]);

    // --- Compute initial values with local changes ---
    const baseInitialValues = useMemo(
        () => ({
            ...getInitialRowValues(authController, collection, path, status, currentEntity, customizationController.propertyConfigs),
            ...parentLinkValues
        }),
        [authController, collection, path, status, currentEntity, customizationController.propertyConfigs, parentLinkValues]
    );

    const localChangesBackup = getLocalChangesBackup(collection);
    const autoApplyLocalChanges = localChangesBackup === "auto_apply";
    const manualApplyLocalChanges = localChangesBackup === "manual_apply";

    const localChangesDataRaw = useMemo(() => hasRowId(entityId)
        ? getRowFromCache(path + "/" + entityId)
        : getRowFromCache(path + "#new"), [entityId, path]);

    const [localChangesCleared, setLocalChangesCleared] = useState<boolean>(false);

    // `initialDirtyValues` is deliberately *not* merged in here any more. This
    // value is the form's baseline, and an edit folded into the baseline is
    // indistinguishable from saved data — which is how an edit carried over
    // from the side panel arrived reading "Saved". {@link AdminRowForm} applies
    // it as an overlay on the values instead, so the difference survives.
    //
    // The auto-applied local-changes backup is still folded in, unchanged, and
    // has the same shape of problem: a restored draft opens undirty and cannot
    // be saved until a field is touched. Left as it is rather than changed
    // blind, since nothing here exercises that path.
    const computedInitialValues = useMemo(() => {
        return autoApplyLocalChanges && localChangesDataRaw
            ? overlayEdit(baseInitialValues, localChangesDataRaw as Partial<M>)
            : baseInitialValues;
    }, [autoApplyLocalChanges, localChangesDataRaw, baseInitialValues]);

    const localChangesData = useMemo(() => {
        if (!localChangesDataRaw) return undefined;
        // What the form opens showing: the baseline plus any edit handed over by
        // the layout this one replaced. See {@link getUnappliedLocalChanges} for
        // why the banner is measured against that and not against the baseline.
        const openingValues = initialDirtyValues
            ? overlayEdit(computedInitialValues, initialDirtyValues)
            : computedInitialValues;
        return getUnappliedLocalChanges(
            localChangesDataRaw as Partial<M>,
            openingValues as Partial<M>
        );
    }, [localChangesDataRaw, computedInitialValues, initialDirtyValues]);

    const hasLocalChanges = !localChangesCleared && !!localChangesData && Object.keys(localChangesData as object).length > 0;

    const localChangesCacheKey = useMemo(() => {
        return (status === "new" || status === "copy") ? path + "#new" : path + "/" + entityId;
    }, [status, path, entityId]);

    // --- Navigate back ---
    const navigateBack = useCallback(() => {
        if (navigateBackProp) {
            navigateBackProp();
            return;
        }
        if (openRowMode === "side_panel" || openRowMode === "dialog") {
            sidePanelController.close();
        } else {
            window.history.back();
        }
    }, [navigateBackProp, openRowMode, sidePanelController]);

    // --- Cache operations ---
    const clearDirtyCache = useCallback(() => {
        if (status === "new" || status === "copy") {
            removeRowFromMemoryCache(path + "#new");
            removeRowFromCache(path + "#new");
        } else {
            removeRowFromMemoryCache(path + "/" + entityId);
            removeRowFromCache(path + "/" + entityId);
        }
    }, [status, path, entityId]);

    const onReset = useCallback(() => {
        clearDirtyCache();
    }, [clearDirtyCache]);

    const onValuesChangeDeferred = useCallback((values: M, controller: FormexController<M>) => {
        const key = (status === "new" || status === "copy") ? path + "#new" : path + "/" + entityId;
        if (controller.dirty) {
            const touchedValues = getTouchedPropertyValues(values, controller.touched);
            if (Object.keys(touchedValues).length > 0) {
                saveRowToCache(key, touchedValues);
            } else {
                removeRowFromCache(key);
            }
        }
    }, [status, path, entityId]);

    // --- Save via data layer ---
    const onSubmit = useCallback(async (values: M, formex: FormexController<M>): Promise<{ row: Record<string, unknown>; id: string | number } | void> => {
        try {
            const savedEntity = await saveRowWithCallbacks<M>({
                path,
                entityId,
                values,
                previousValues: currentEntity?.values,
                collection,
                status,
                // The version the form's baseline is — it follows the live
                // record, tag and all — so a save made against a version that
                // someone has since replaced is refused, not written over it.
                ifMatch: status === "existing" ? currentEntity?.etag : undefined,
                data: dataClient,
                context,
                afterSave: (updatedEntity: AdminRow<M>) => {
                    // The listener can be faster than the answer, and with a
                    // later version than this one: that is the one to go on from.
                    const over = entityRef.current;
                    const later = over !== undefined && over !== entity
                        && over.etag !== undefined && updatedEntity.etag !== undefined && over.etag !== updatedEntity.etag;
                    setSaved({ record: later ? over : updatedEntity, over });
                    clearDirtyCache();
                    onValuesModified?.(false, updatedEntity.values);
                    onRowChange?.({ row: rowOfAdminRow(updatedEntity, collection), id: String(updatedEntity.id) });
                    setStatus("existing");
                    setEntityId(updatedEntity.id);
                    onStatusChange?.("existing");
                    // `onSaved` is the form's to call: it knows a Save from
                    // an autosave, and a layout reads `onSaved` as the user's
                    // Save — it leaves the editor, or moves to the record's
                    // page. Called here, every autosave did that.
                },
                afterSaveError: (e: Error) => {
                    // Refused because the record moved on between the last
                    // version the form saw and this save. The new version is
                    // on its way over the listener, and the form rebases the
                    // edit onto it, marking what changed underneath.
                    // Read by code, not `instanceof`: the error can come from
                    // another copy of the types package.
                    const changedElsewhere = typeof e === "object" && e !== null
                        && "code" in e && e.code === "PRECONDITION_FAILED";
                    // One that got no answer carries the server's address and
                    // the browser's words, which are for the console.
                    const unreached = typeof e === "object" && e !== null
                        && "code" in e && e.code === "NETWORK_ERROR";
                    snackbarController.open({
                        type: "error",
                        title: t("error_saving_entity"),
                        message: changedElsewhere ? t("error_record_changed_elsewhere")
                            : unreached ? t("error_server_unreachable") : e && refusalReason(e, collection.properties, t)
                    });
                    console.error("Error saving entity", path, entityId, e);
                }
            });

            const autoSave = collection.formAutoSave;
            if (!autoSave) {
                snackbarController.open({
                    type: "success",
                    message: `${collection.singularName ?? collection.name}: ${t("saved_correctly")}`
                });
            }

            const eventName: AnalyticsEvent = status === "new"
                ? "new_entity_saved"
                : (status === "copy" ? "entity_copied" : (status === "existing" ? "entity_edited" : "unmapped_event"));
            analyticsController.onAnalyticsEvent?.(eventName, { path });

            return { row: rowOfAdminRow(savedEntity, collection), id: savedEntity.id };
        } catch (e: unknown) {
            console.error(e);
            throw e;
        }
    }, [path, entityId, entity, currentEntity, collection, status, dataClient, context, clearDirtyCache, onValuesModified, onRowChange, onStatusChange, snackbarController, analyticsController, t]);

    // --- Unique field validation via data layer ---
    const uniqueFieldValidator = useCallback(async ({
        name,
        value
    }: { name: string; value: unknown }) => {
        try {
            const accessor = dataClient.table(path);
            const { data } = await accessor.find({
                where: { [name]: ["==", value] },
                limit: 2
            });
            const otherEntities = hasRowId(entityId) ? data.filter(e => String(e.id) !== String(entityId)) : data;
            return otherEntities.length === 0;
        } catch (e: unknown) {
            console.error("Error checking unique field", e);
            return true;
        }
    }, [dataClient, path, entityId]);

    // --- Plugin slots ---
    const parentCollectionSlugs = collectionRegistryController.getParentCollectionSlugs(path);
    const parentRowIds = collectionRegistryController.getParentEntityIds(path);

    // Build a minimal formContext for plugin slot props — the full one is built inside AdminRowForm
    const formActionProps: GivenSlotProps<"form.before"> = useMemo(() => ({
        id: entityId,
        parentCollectionSlugs,
        parentRowIds,
        path,
        status,
        collection: collection as AdminCollection,
        context,
        // Genuinely absent here, and `PluginFormActionProps` declares it
        // optional — so this needed no conversion at all. Asserting a
        // `FormContext` onto `undefined` told every plugin slot the opposite of
        // the comment three lines up.
        formContext: undefined,
        openRowMode,
        disabled: false
    }), [entityId, parentCollectionSlugs, parentRowIds, path, status, collection, context, openRowMode]);

    // `form.actions` is rendered by the entity view's identity bar, which has
    // the real formContext and does not cost a footer. Rendering it here too
    // would show Autofill twice.
    const pluginFormBefore = useSlot("form.before", formActionProps);
    const pluginFormAfter = useSlot("form.after", formActionProps);

    return (
        <AdminRowForm<M>
            {...restProps}
            path={path}
            id={entityIdProp}
            collection={collection}
            row={currentEntity ? rowOfAdminRow(currentEntity, collection) : undefined}
            initialStatus={initialStatus}
            initialDirtyValues={initialDirtyValues}
            // Reported by the form, once per Save and never for an autosave.
            // `onSubmit` above does not report it too: that called it twice.
            onSaved={onSaved}
            onValuesModified={onValuesModified}
            onStatusChange={onStatusChange}
            openRowMode={openRowMode}
            navigateBack={navigateBack}
            // Headless callbacks
            onSubmit={onSubmit}
            onValuesChangeDeferred={onValuesChangeDeferred}
            onReset={onReset}
            uniqueFieldValidator={uniqueFieldValidator}
            lockedPropertyKeys={lockedPropertyKeys}
            // Slots
            beforeFields={pluginFormBefore}
            afterFields={pluginFormAfter}
            pluginActions={[]}
            // Local changes
            computedInitialValues={computedInitialValues as Partial<M>}
            hasLocalChanges={hasLocalChanges}
            localChangesData={localChangesData as Partial<M>}
            manualApplyLocalChanges={manualApplyLocalChanges}
            localChangesCacheKey={localChangesCacheKey}
            onClearLocalChanges={() => setLocalChangesCleared(true)}
        />
    );
}

/**
 * The key property's value for a new record created under a known id: the id,
 * under the one property the collection marks `isId`. Empty when the record
 * is not new, has no id, or the collection declares no single key property —
 * then the id travels as the id the record is created with instead.
 */
function newRecordIdValues(
    collection: AdminCollection,
    status: RowStatus,
    entityId: string | number | undefined
): Record<string, unknown> {
    if (status !== "new" || entityId === undefined) return {};
    const keys = Object.entries(collection.properties ?? {})
        .filter(([, property]) => typeof property === "object" && property !== null && "isId" in property && Boolean(property.isId))
        .map(([key]) => key);
    return keys.length === 1 ? { [keys[0]]: entityId } : {};
}
