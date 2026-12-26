
import type { FormContext } from "../types/fields";
import { flushSync } from "react-dom";
import React, { Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RowStatus } from "@corabase/types";
import type { AdminRowFormProps } from "../types/components/EntityFormProps";
import { deepEqual as equal } from "fast-equals";

import { ErrorBoundary, isKeyHandled } from "@corabase/ui";
import { useDebouncedCallback } from "@corabase/ui";
import { getDefaultValuesFor, getCopyValues, AdminRow, RowValues } from "@corabase/cms-types";
import { hasRowId } from "../util/identity";
import { isDisabled, isReadOnly } from "@corabase/app";
import { useAuthController, useCustomizationController, useSnackbarController, useTranslation } from "@corabase/app";

import { getFormFieldKeys, resolveFormLayout } from "@corabase/app";
import type { ResolvedFormField, ResolvedFormLayout } from "@corabase/app";
import type { AdminCollection, Properties, Property } from "@corabase/cms-types";
import { Alert, Button, CircularProgressCenter, cls, defaultBorderMixin, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@corabase/ui";
import { Formex, FormexController, getIn, replayEdits, useCreateFormex } from "@corabase/forms";

import { FormRail, RowMeta } from "./components/FormRail";
import { FormSections } from "./components/FormSections";
import { useRailVisible } from "./components/useRailVisible";
import { FormFieldsContext, renderFormField } from "./FormFieldsContext";
import type { FormFieldsContextValue } from "./FormFieldsContext";
import { domScopeFromId, FormDomScopeContext } from "./form_dom_ids";
import { propertiesOfFields } from "./resolve_cell_property";
import { collectionShowing } from "./collection_showing";
import { flattenKeys } from "@corabase/app";
import { ErrorFocus } from "./components/ErrorFocus";
import { applyValueTransforms, CustomFieldValidator, getEntitySchema, uniqueValueErrors } from "./validation";
import { formViewer, resolvePropertiesForValidation, withoutUnwritableDefaults } from "./resolve_form_properties";
import { EntityFormActions } from "./EntityFormActions";
import type { RowFormActionsProps } from "../types/components/EntityFormActionsProps";
import { LocalChangesMenu } from "./components/LocalChangesMenu";
import { useUndoableDiscard } from "./useUndoableDiscard";
import { ownsKeystroke, registerKeyboardScope } from "./form_keyboard_scope";
import { createFormUploadTracker, FormUploadsContext } from "./form_uploads";
import { createFormPendingEdits, FormPendingEditsContext } from "./form_pending_edits";
import { useFocusOverSave } from "./useFocusOverSave";
import { useFocusOverCreate } from "./useFocusOverCreate";
import { beginEditOverCreate, handOverEdit, takeEditOverCreate } from "./edit_over_create";
import { latestRecord, savedOver, type SavedOver } from "./latest_record";
import { adminRowOfRow, idOfRow, rowOfAdminRow } from "@corabase/app";

import {
    getChangedProperties,
    overlayEdit,
    serverViolationErrors,
    withoutUnsetNulls,
    zodToFormErrors
} from "./form_utils";
import { readRenamedProps, withOldNames } from "@corabase/cms-types";
import { ROW, ROW_FORM } from "../util/old_names";
import { blankTextOf } from "../util/blank_text";
import { renderBuilder } from "../util/render_builder";
import { trackUnsavedWrite } from "../util/unsaved_writes";
import { jsx } from "react/jsx-runtime";

type CollectionProperty = NonNullable<AdminCollection["properties"][string]>;

/**
 * Headless entity form component.
 *
 * Renders a form for a entity collection without any admin or backend dependencies.
 * All backend concerns (save, caching, analytics, plugin slots) are provided via
 * callback props. For admin-connected usage, use {@link RowFormBinding} instead.
 *
 * @group Components
 */
export function AdminRowForm<M extends Record<string, unknown>>(given: AdminRowFormProps<M>) {
    const {
        path,
        id: entityIdProp,
        collection,
        onValuesModified,
        onIdChange,
        onSaved,
        row: rowProp,
        initialDirtyValues,
        onFormContextReady,
        initialStatus,
        className,
        onStatusChange,
        onRowChange,
        openRowMode = "full_screen",
        formex: formexProp,
        disabled: disabledProp,
        Builder,
        parentCollectionSlugs,
        parentRowIds,
        RowFormActionsComponent = EntityFormActions,
        showDefaultActions = true,
        navigateBack: navigateBackProp,
        children,
        fields: fieldsProp,
        layout: customLayout,
        compact = false,
        // Headless callback props
        onSubmit: onSubmitProp,
        onValuesChangeDeferred: onValuesChangeDeferredProp,
        onReset: onResetProp,
        uniqueFieldValidator: uniqueFieldValidatorProp,
        lockedPropertyKeys,
        // Slots
        beforeFields,
        afterFields,
        pluginActions: pluginActionsProp,
        // Local changes (managed externally)
        computedInitialValues,
        hasLocalChanges: hasLocalChangesProp,
        localChangesData,
        manualApplyLocalChanges,
        localChangesCacheKey,
        onClearLocalChanges
    } = readRenamedProps<AdminRowFormProps<M>>("AdminRowForm", given, ROW_FORM);

    const navigateBack = useCallback(() => {
        if (navigateBackProp) {
            navigateBackProp();
        }
    }, [navigateBackProp]);

    const authController = useAuthController();
    const [status, setStatus] = useState<RowStatus>(initialStatus);

    // The record the row stands for: the admin's own, where the row came from
    // it — its relations' loaded targets, its dates and its version kept.
    const entityProp = useMemo(() => rowProp
        ? adminRowOfRow(rowProp, entityIdProp ?? idOfRow(rowProp, collection) ?? "", path, collection) as AdminRow<M>
        : undefined, [rowProp, entityIdProp, path, collection]);

    /**
     * The record as this form last saved it. A create turns the form into the
     * editor of the record it made, and the `row` prop names that record
     * only once the caller has caught up — a caller that never does (the form
     * used on its own) left an "existing" form with no record: it re-seeded
     * itself with the defaults and refused the next Save.
     */
    const [savedEntity, setSavedEntity] = useState<SavedOver<M> | undefined>(undefined);
    const entity = latestRecord(entityProp, savedEntity, status);
    const entityPropRef = useRef(entityProp);
    entityPropRef.current = entityProp;

    const updateStatus = (status: RowStatus) => {
        setStatus(status);
        onStatusChange?.(status);
    };

    /**
     * The autosave due: the whole form it was taken from — which is what
     * validation judges. What it writes is worked out when it fires: by then
     * an earlier autosave may have created the record, and this one is an
     * update of it, not another create.
     */
    const [valuesToBeSaved, setValuesToBeSaved] = useState<{ values: M } | undefined>(undefined);
    /**
     * The save being written, an autosave or the user's own, until it lands or
     * fails.
     */
    const writeUnderWay = useRef<{ auto: boolean, values: M, sent: SentValues<M>, landed: Promise<Landed<M> | undefined> } | undefined>(undefined);
    // Leaving the form runs the autosave that was due. An edit it does not
    // write then has no form left to show it in.
    const snackbarController = useSnackbarController();
    const gone = useRef(false);
    useEffect(() => {
        gone.current = false;
        return () => { gone.current = true; };
    }, []);
    useDebouncedCallback(valuesToBeSaved, () => {
        if (!valuesToBeSaved || !onSubmitProp) return;
        if (writeUnderWay.current) {
            // The write before this one has not landed, and what it returns
            // decides whether this one creates or updates: try again later.
            setValuesToBeSaved({ ...valuesToBeSaved });
            return;
        }
        const pending = valuesToBeSaved.values;
        const sent = sentValues(pending);
        const toSave = payloadFor(pending);
        // A Save the user asked for has written it already.
        if (status === "existing" && Object.keys(toSave).length === 0) return;
        setIsSavingAutoSave(true);
        const stored = trackUnsavedWrite();
        // An autosave is a save, and is held to what Save is held to. It
        // wrote every edit unchecked; a form that does not validate now shows
        // why, and writes nothing until it does.
        const landed = validateForSave(pending)
            .then((errors) => {
                if (Object.keys(errors).length > 0) {
                    if (gone.current) {
                        snackbarController.open({
                            type: "error",
                            title: t("error_saving_entity"),
                            message: Object.entries(errors)
                                .map(([key, error]) => `${collection.properties?.[key]?.name ?? key}: ${error}`)
                                .join(" ")
                        });
                        return;
                    }
                    setSaveFailed(true);
                    formex.validate();
                    return;
                }
                return onSubmitProp(toSave as M, formex);
            })
            .then((result) => {
                if (!result) return;
                // ...and the form learns what it saved, as it does after a
                // Save: it is now the editor of that record. It threw the
                // result away, so a New form stayed "new" and every later
                // autosave created the record again. Not reported through
                // `onSaved`, which is the user's Save: a layout closes the
                // editor or moves to the record's page on it.
                const saved = adminRowOfRow(result.row, result.id, path, collection) as AdminRow<M>;
                const landed = landedNow(saved);
                afterSave(saved, { auto: true });
                followSaved(sent, landed, { auto: true });
                return landed;
            })
            .catch((e) => {
                console.error(e);
                setSavingError(e);
                setSaveFailed(true);
                // The fields the server refused, marked as a Save marks them;
                // an autosave has no submit to make them show, so it counts one.
                const fieldErrors = serverViolationErrors(e, Object.keys(collection.properties ?? {}));
                if (Object.keys(fieldErrors).length > 0) {
                    for (const [key, message] of Object.entries(fieldErrors)) formex.setFieldError(key, message);
                    formex.setSubmitCount(formex.submitCount + 1);
                }
                return undefined;
            })
            .finally(() => {
                writeUnderWay.current = undefined;
                setIsSavingAutoSave(false);
                stored();
            });
        writtenOver.current = entityProp;
        writeUnderWay.current = { auto: true, values: pending, sent, landed };
    }, false, 2000);

    /** `values` as the form holds them now: an edit of the baseline it has now. */
    const sentValues = (values: M): SentValues<M> => ({ values, baseline: formexRef.current.initialValues });
    const landedNow = (saved: AdminRow<M>): Landed<M> => ({
        saved,
        values: (savedOver(saved, writtenOver.current, entityPropRef.current).record.values ?? {}) as M
    });

    /**
     * What `current` is once `sent` is stored: what the user typed while it was
     * being written, over what the server made of the rest.
     */
    const editedSince = (sent: SentValues<M>, { values }: Landed<M>, current: SentValues<M>): M => {
        // The listener can deliver a version before the save is answered, and
        // even while it is: what that moved in the form since is no edit.
        const sentByNow = replayEdits(sent.baseline, current.baseline, sent.values).values;
        return replayEdits(sentByNow, values, current.values).values;
    };

    const hasUnsavedSince = (sent: SentValues<M>, landed: Landed<M>): boolean => {
        pendingEdits.flush();
        return pendingEdits.isHolding()
            || !equal(editedSince(sent, landed, sentValues(formexRef.current.values)), landed.values);
    };

    /**
     * After a save of `sent`: the saved record is the form's baseline, and
     * what the user typed while it was being written stays in the form, still
     * to be saved. Resetting to the saved values alone would drop those
     * keystrokes; following them only through the baseline would mark each
     * one as changed elsewhere.
     */
    const followSaved = (sent: SentValues<M>, landed: Landed<M>, { auto = false }: { auto?: boolean } = {}) => {
        pendingEdits.flush();
        const live = formexRef.current;
        const savedValues = landed.values;
        const current = editedSince(sent, landed, sentValues(live.values));
        lastSavedValues.current = savedValues as RowValues<M>;
        // The caller hands the saved record back: no change from elsewhere.
        followedBaseline.current = savedValues;
        resetAfterWrite.current = auto ? "autosave" : "save";
        live.resetForm({
            values: savedValues,
            touched: auto ? live.touched : touchedSince(live.touched, sent.values, live.values)
        });
        resetAfterWrite.current = undefined;
        if (!equal(current, savedValues)) live.setValues(current);
        // The container was told that the form has nothing to save, and may
        // have been told so by a form that has.
        setLandings(count => count + 1);
    };
    const [landings, setLandings] = useState(0);

    /** The baseline the form last followed; see the effect that follows it, below. */
    const followedBaseline = useRef<Record<string, unknown> | undefined>(undefined);

    /**
     * The properties the record changed underneath an edit of the user's own,
     * keyed to the value they changed to — each one shown as "updated
     * elsewhere" while the form still holds something else. Filled by the
     * effect that follows the baseline, below.
     */
    const [underlyingChanges, setUnderlyingChanges] = useState<Record<string, unknown>>({});

    /**
     * Rules the stored record already broke, on fields this edit leaves alone —
     * shown, and not held against the save. Keyed like `formex.errors`.
     */
    const [predatingViolations, setPredatingViolations] = useState<Record<string, unknown>>({});

    const initialEntityId: string | number | undefined = useMemo(() => {
        if (status === "new" || status === "copy") {
            return undefined;
        } else {
            return entityIdProp;
        }
    }, [entityIdProp, status]);

    const [entityId, setEntityId] = useState<string | number | undefined>(initialEntityId);
    const [savingError, setSavingError] = useState<Error | undefined>();
    const [isSavingAutoSave, setIsSavingAutoSave] = useState<boolean>(false);
    // The last attempt to save did not write the edit. In a form that saves
    // itself this, and not the edit alone, is what leaving would lose.
    const [saveFailed, setSaveFailed] = useState<boolean>(false);
    const [discardDialogOpen, setDiscardDialogOpen] = useState<boolean>(false);

    const discard = useUndoableDiscard();

    const autoSave = collection.formAutoSave;

    // Use externally computed initial values if provided, otherwise compute from entity + collection
    const baseInitialValues = useMemo(() => {
        if (computedInitialValues !== undefined) {
            return computedInitialValues;
        }
        // Fallback: compute from entity/collection (requires authController from context)
        // In headless mode without computedInitialValues, use entity values or defaults
        if (status === "copy" && entity) {
            return getCopyValues(collection, entity.values ?? getDefaultValuesFor(collection.properties));
        }
        if (status === "existing" && entity) {
            return entity.values ?? getDefaultValuesFor(collection.properties);
        }
        return getDefaultValuesFor(collection.properties);
    }, [computedInitialValues, collection, status, entity]);

    const [localChangesCleared, setLocalChangesCleared] = useState<boolean>(false);

    const hasLocalChanges = hasLocalChangesProp !== undefined
        ? (hasLocalChangesProp && !localChangesCleared)
        : false;

    const onSubmit = (values: RowValues<M>) => {

        setSavingError(undefined);

        if (status === "existing") {
            if (!entity?.id) throw Error("Form misconfiguration when saving, no id for existing entity");
        } else if (status !== "new" && status !== "copy") {
            throw Error("New FormType added, check AdminRowForm");
        }

        if (!onSubmitProp) {
            console.warn("AdminRowForm: no onSubmit callback provided. Form submission has no effect.");
            return;
        }

        return write(values, { ofForm: true }).then(() => undefined);
    };

    /**
     * What the form opens showing, when that is not what is stored — an edit
     * carried over from the side panel's "open full screen", or a draft
     * restored from the local-changes backup.
     *
     * The merge is deliberately *not* folded into the baseline. `mergeDeep`
     * used to produce a single `initialValues` that served as both, with a
     * `initialDirty: true` bolted on beside it to say what the baseline could
     * no longer show — and that flag survived exactly one render, because the
     * record's data arriving replaced the baseline and the form recomputed
     * dirty as false against a baseline that already contained the edit.
     *
     * Read once, at mount: this is a handoff, and re-reading it every render
     * tied the form to a cache that is cleared as soon as it has been consumed.
     */
    const initialModifiedValues = useRef(
        initialDirtyValues && Object.keys(initialDirtyValues).length > 0
            ? overlayEdit(baseInitialValues as Partial<M>, initialDirtyValues as Partial<M>)
            : undefined
    ).current;

    /**
     * Every key of the handed-over edit, marked touched. Read once, at mount,
     * like the edit itself: it was rebuilt on every render — a key-value map
     * of 1,000 entries cost ~60 ms per keystroke — by a spread that copied the
     * map once per key.
     */
    const [initialTouched] = useState<Record<string, boolean>>(() => {
        const touched: Record<string, boolean> = {};
        if (initialDirtyValues) {
            for (const key of flattenKeys(initialDirtyValues)) touched[key] = true;
        }
        return touched;
    });

    // A Save waits for a file still uploading: its path reaches the values
    // only when the upload ends. See `form_uploads.ts`.
    const [uploadTracker] = useState(createFormUploadTracker);
    // And for what a field has not written yet. See `form_pending_edits.ts`.
    const [holdsBackEdit, setHoldsBackEdit] = useState(false);
    const [pendingEdits] = useState(() => createFormPendingEdits(setHoldsBackEdit));
    // Whose reset the one under way is. Any but the form's own after it wrote
    // the values throws the edit away: the user's Discard, a revert.
    const resetAfterWrite = useRef<"save" | "autosave" | undefined>(undefined);

    const internalFormex = useCreateFormex<M>({
        initialValues: baseInitialValues as M,
        beforeSubmit: () => {
            pendingEdits.commit();
            return uploadTracker.wait();
        },
        initialModifiedValues: initialModifiedValues as M | undefined,
        debugId: `AdminRowForm:${path}/${entityIdProp}`,
        initialTouched,
        onSubmit,
        onReset: () => {
            setUnderlyingChanges({});
            // A key still being typed outlives an autosave of another field.
            if (resetAfterWrite.current !== "autosave") {
                pendingEdits.settle(resetAfterWrite.current === "save" ? "saved" : "discarded");
            }
            onResetProp?.();
            // The stored values — a reset returns the form to them, and by now
            // that is the baseline whether or not it was at mount.
            onValuesModified?.(false, baseInitialValues as M);
        },
        onValuesChangeDeferred: (values, controller) => {
            handOverEdit(status === "existing" ? `${path}/${entityId}` : `${path}#new`, values);
            onValuesChangeDeferredProp?.(values, controller);
        },
        validation: (values) => validateForSave(values)
    });
    const formex: FormexController<M> = formexProp ?? internalFormex;
    // The form as it is now, for a save that lands after the render it began in.
    const formexRef = useRef(formex);
    formexRef.current = formex;

    // This form can have been drawn while the form of a new record, which it
    // takes over from, was still on screen and typed in: what it opens with is
    // what was handed over last.
    useLayoutEffect(() => {
        if (status !== "existing" || !hasRowId(entityId)) return;
        const last = takeEditOverCreate(`${path}/${entityId}`);
        if (!last) return;
        const values = overlayEdit(formex.initialValues, last as Partial<M>) as M;
        if (equal(values, formex.values)) return;
        formex.setValues(values);
        for (const key of Object.keys(last)) formex.setFieldTouched(key, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it goes on screen
    }, []);

    /**
     * The errors that stop a save of `values`. Formex runs it on submit, and
     * the autosave runs it before each write.
     */
    async function validateForSave(values: M): Promise<Record<string, string>> {
        const errors = { ...await validationErrorsFor(values), ...unshownRequiredErrors(), ...pendingEdits.errors() };
        if (status !== "existing" || !entity?.values || Object.keys(errors).length === 0) {
            setPredatingViolations({});
            return errors;
        }
        // A record stored before a rule existed still breaks it, and the
        // server — which judges only what is sent — would take an
        // unrelated edit. So a field the user did not change, that the
        // stored record already broke, is a warning and not a refusal. A
        // field they changed must be valid, and so must one their edit
        // made invalid: a rule that reads the edited value is the edit's.
        const edited = getChangedProperties<M>(values, entity.values as Partial<M>);
        const storedErrors = await validationErrorsFor(entity.values as M);
        const blocking: Record<string, string> = {};
        const predating: Record<string, string> = {};
        for (const [key, error] of Object.entries(errors)) {
            if (!(key in edited) && key in storedErrors) predating[key] = error;
            else blocking[key] = error;
        }
        setPredatingViolations(predating);
        return blocking;
    }

    // One form takes a shortcut: the one the focus is in, else the one
    // mounted last (the top panel). Registered once per mount, so the order
    // is the order the forms opened in. See `form_keyboard_scope.ts`.
    const keyboardScope = useRef<ReturnType<typeof registerKeyboardScope> | undefined>(undefined);
    useEffect(() => {
        const scope = registerKeyboardScope(() => formElementRef.current);
        keyboardScope.current = scope;
        return () => {
            scope.unregister();
            keyboardScope.current = undefined;
        };
    }, []);

    useEffect(() => {

        const handleKeyDown = (e: KeyboardEvent) => {
            // A layer above the form (a dialog, a menu) already acted on it.
            if (isKeyHandled(e)) return;
            if (!keyboardScope.current || !ownsKeystroke(keyboardScope.current, e)) return;
            const isUndo = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z";
            const isRedo =
                ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "z") ||
                ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "y");
            const isSave = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s";

            if (isSave && !disabledProp) {
                // Also with nothing to save, as right after a save: the
                // browser would offer to save the page.
                e.preventDefault();
                if (formex.dirty) formex.handleSubmit();
            } else if (isUndo && formex.canUndo) {
                e.preventDefault();
                formex.undo();
            } else if (isRedo && formex.canRedo) {
                e.preventDefault();
                formex.redo();
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);

    }, [formex, disabledProp]);

    /** The record a caller handed in when the save under way began. */
    const writtenOver = useRef<AdminRow<M> | undefined>(undefined);

    /**
     * `reportAs`: the status the form had when the user pressed Save, for a
     * Save that waited for an autosave in flight (see `save`).
     */
    const afterSave = (
        updatedEntity: AdminRow<M>,
        { auto = false, reportAs }: { auto?: boolean, reportAs?: RowStatus } = {}
    ) => {
        setSavedEntity(savedOver(updatedEntity, writtenOver.current, entityPropRef.current));
        setSaveFailed(false);
        onResetProp?.();
        onValuesModified?.(false, updatedEntity.values);
        onRowChange?.({ row: rowOfAdminRow(updatedEntity, collection), id: String(updatedEntity.id) });
        updateStatus("existing");
        setEntityId(updatedEntity.id);

        if (!auto) reportSaved(updatedEntity, reportAs ?? status);
    };

    const reportSaved = (savedEntity: AdminRow<M>, savedStatus: RowStatus, unsavedChanges = false) => {
        // Its page may be another from here: `onSaved` is what goes there.
        if (savedStatus !== "existing") keepFocusOverCreate(String(savedEntity.id));
        onSaved?.({
            row: rowOfAdminRow(savedEntity, collection),
            id: String(savedEntity.id),
            status: savedStatus,
            path,
            collection,
            unsavedChanges
        });
    };

    // What the form opened with counts as saved: a New form nobody touched
    // has nothing to autosave. Seeded with `entity?.values`, which a new
    // record does not have, the first autosave wrote a record of defaults.
    const lastSavedValues = useRef<RowValues<M> | undefined>(baseInitialValues as RowValues<M>);
    /** What a save of `values` writes. */
    const payloadFor = (values: RowValues<M>): RowValues<M> => {
        // An existing record sends only what changed; a new one or a copy
        // sends what it holds, less what the user could not have written.
        //
        // The string transforms a property declares change what is written;
        // validation has already judged the transformed value. In an existing
        // record they are the edit's: a stored value the rule would change is
        // the record's own, and is not rewritten by a save of something else.
        if (status === "existing") {
            const stored = (entity?.values ?? {}) as Partial<M>;
            const edited = applyValueTransforms(getChangedProperties<M>(values, stored), collection.properties);
            return getChangedProperties<M>({ ...stored, ...edited }, stored) as RowValues<M>;
        }
        const writtenValues = applyValueTransforms(values, collection.properties);
        return withoutUnwritableDefaults<M>(
            status === "new"
                ? withoutUnsetNulls(writtenValues, baseInitialValues as Partial<M>)
                : writtenValues,
            baseInitialValues as Partial<M>,
            collection.properties,
            formViewer(authController)
        ) as RowValues<M>;
    };

    /**
     * Save `values`. `auto` is the autosave: it waits for the user to stop
     * typing. Anything else — Save, "Save & close", app code — writes now:
     * with autosave on it only pushed the autosave back, so "Save & close"
     * never closed.
     */
    const save = async (
        values: RowValues<M>,
        { auto = false }: { auto?: boolean } = {}
    ): Promise<AdminRow<M> | void> => {
        if (!auto) return (await write(values))?.saved;
        if (Object.keys(payloadFor(values)).length === 0 && status === "existing" && entity) return entity;
        lastSavedValues.current = values;
        if (onSubmitProp) setValuesToBeSaved({ values: values as M });
    };

    /**
     * Write `values` now. Resolves with what was sent and the record it made,
     * unless nothing was saved.
     *
     * `ofForm`: they are the form's own values, not app code's. The form then
     * follows what was saved, and keeps what was typed meanwhile.
     */
    const write = async (
        values: RowValues<M>,
        { reportAs, ofForm = false, formValues = ofForm ? values as M : formexRef.current.values }:
            { reportAs?: RowStatus, ofForm?: boolean, formValues?: M } = {}
    ): Promise<Landed<M> | undefined> => {
        const given = sentValues(values as M);
        // What the form held of them. What it holds otherwise once the save
        // has landed was typed meanwhile.
        const sent = sentValues(formValues);
        const before = writeUnderWay.current;
        if (before) {
            // What the save under way returns decides what this one is: for a
            // New form, it is creating the record and this one updates it.
            // Writing now, from a form that still read "new", created the
            // record a second time. So this one waits for it, and runs once the
            // form — and its container's `onSubmit` — have caught up with what
            // it returned.
            const pressedAs = reportAs ?? status;
            const landed = await before.landed;
            // Refused with the same values already.
            if (!landed && equal(values, before.values)) return undefined;
            // The values the Save was pressed with, moved onto the record that
            // was saved: what the server filled in (its key, for a create) is
            // no edit of the user's, and diffed as one it was sent back emptied.
            const onSaved = (held: SentValues<M>) => landed ? editedSince(before.sent, landed, held) : held.values;
            return new Promise((resolve, reject) => {
                const waiting: WaitingSave<M> = {
                    values: onSaved(given),
                    formValues: onSaved(sent),
                    ofForm,
                    // An autosave is not reported as the user's Save, and this one is.
                    reportAs: before.auto ? pressedAs : undefined,
                    settled: [{ resolve, reject }]
                };
                // Pressed twice while it waited: one save, of the later values.
                setWaitingSave(previous => previous
                    ? { ...waiting, reportAs: previous.reportAs, settled: [...previous.settled, ...waiting.settled] }
                    : waiting);
            });
        }

        const valuesToSave = payloadFor(values);

        if (status === "existing" && Object.keys(valuesToSave).length === 0 && entity) {
            // Written already, by the autosave this Save waited for: still the
            // user's Save, and reported as one ("Save & close" closes on it).
            const landed = landedNow(entity);
            if (reportAs) reportSaved(entity, reportAs, hasUnsavedSince(sent, landed));
            if (ofForm) followSaved(sent, landed);
            return landed;
        }

        lastSavedValues.current = values;

        if (!onSubmitProp) return undefined;

        // The autosave that was due has nothing left to write.
        setValuesToBeSaved(undefined);

        const landing = Promise.resolve(onSubmitProp(valuesToSave as M, formex))
            .then((result): Landed<M> | undefined => {
                if (!result) return undefined;
                const saved = adminRowOfRow(result.row, result.id, path, collection) as AdminRow<M>;
                const landed = landedNow(saved);
                const createdKey = status !== "existing" && ofForm ? `${path}/${saved.id}` : undefined;
                if (!hasUnsavedSince(sent, landed)) {
                    if (createdKey) beginEditOverCreate(`${path}#new`, createdKey, landed.values, landed.values);
                    afterSave(saved, { reportAs });
                    if (ofForm) followSaved(sent, landed);
                    return landed;
                }
                // The form holds its edit of the saved record by the time a
                // layout hears of the save: it can hand it to the next form.
                afterSave(saved, { auto: true });
                if (ofForm) flushSync(() => followSaved(sent, landed));
                if (createdKey) beginEditOverCreate(`${path}#new`, createdKey, landed.values, formexRef.current.values);
                reportSaved(saved, reportAs ?? status, true);
                return landed;
            })
            .catch(e => {
                console.error(e);
                setSavingError(e);
                setSaveFailed(true);
                // The fields the server refused, marked where the user can
                // see them — not only the sentence in the footer.
                const fieldErrors = serverViolationErrors(e, Object.keys(collection.properties ?? {}));
                for (const [key, message] of Object.entries(fieldErrors)) formex.setFieldError(key, message);
                return undefined;
            })
            .finally(() => {
                writeUnderWay.current = undefined;
            });
        writtenOver.current = entityProp;
        writeUnderWay.current = { auto: false, values: values as M, sent, landed: landing };
        return landing;
    };

    /** A Save that waited for the one under way, run on the render after it landed. */
    const [waitingSave, setWaitingSave] = useState<WaitingSave<M> | undefined>(undefined);
    useEffect(() => {
        if (!waitingSave) return;
        setWaitingSave(undefined);
        const { values, formValues, ofForm, reportAs, settled } = waitingSave;
        // Not inside the effect: it can have the fields write what they hold.
        Promise.resolve().then(() => write(values, { reportAs, ofForm, formValues })).then(
            (landed) => settled.forEach(({ resolve }) => resolve(landed)),
            (error) => settled.forEach(({ reject }) => reject(error)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per waiting Save; `write` is rebuilt every render and this closure already holds the render's current one
    }, [waitingSave]);

    const disabled = formex.isSubmitting || Boolean(disabledProp);
    // The record as app code is handed it: the form's context, a Builder.
    const row = entity ? rowOfAdminRow(entity, collection) : undefined;

    const formContext: FormContext<M> = {
        setFieldValue: useCallback((key: string, value: unknown) => formex.setFieldValue(key, value), []),
        values: formex.values,
        collection,
        id: entityId,
        path,
        save,
        submit: formex.handleSubmit,
        formex,
        row,
        savingError,
        status,
        openRowMode,
        disabled,
        isSaving: formex.isSubmitting || isSavingAutoSave
    };

    /**
     * The context the fields get. Not `formContext`: that one is a new object
     * per render, and a field memoised on its own value would re-render for it
     * on every keystroke anywhere in the form.
     *
     * This one changes identity only with what a field may draw from it — the
     * record, its status, the form's `version` (a reset or re-seed) — and reads
     * `values`, `formex` and `save` through a ref, so a field that did not
     * re-render still sees the current ones from its callbacks (a storage path
     * builder, a markdown file name). A field that reads another field's value
     * *while rendering* has to re-render with it; `PropertyFieldBinding` keeps
     * those — custom `Field`s, `dynamicProps`, `conditions` — on that path.
     */
    const latestRef = useRef({ formex, save });
    latestRef.current = { formex, save };
    const isSaving = formex.isSubmitting || isSavingAutoSave;
    const fieldContext: FormContext<M> = useMemo(() => ({
        get values() {
            return latestRef.current.formex.values;
        },
        get formex() {
            return latestRef.current.formex;
        },
        setFieldValue: formContext.setFieldValue,
        save: (values: M) => latestRef.current.save(values),
        submit: () => latestRef.current.formex.handleSubmit(),
        collection,
        id: entityId,
        path,
        row,
        savingError,
        status,
        openRowMode,
        // Not over a save: what is typed during one is an edit made after it.
        disabled: Boolean(disabledProp),
        isSaving
        // `formex.version` is a key, not an input: a reset or re-seed has to
        // hand the fields a new context even though nothing above reads it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [formContext.setFieldValue, collection, entityId, path, row, savingError, status, openRowMode, disabledProp, isSaving, formex.version]);

    useEffect(() => {
        onFormContextReady?.(formContext);
        // `formex.version` only moves on `resetForm`, so these deps used to hand
        // the container one snapshot at mount and never another. That was
        // invisible while Save lived inside the form and read `formex` directly;
        // once the identity bar owned Save, its `dirty` was frozen false and the
        // button never enabled — for any field, not just the one that exposed
        // it. Custom entity views read `formContext.values` through the same
        // channel and were reading a stale copy too.
        //
        // Deps are the state *transitions* a container cares about, not
        // `formex.values`: re-publishing on every keystroke would re-render the
        // whole entity view per character.
    }, [
        formex.version, collection, entityId, path,
        formex.dirty, formex.isSubmitting, formex.submitCount, isSavingAutoSave
    ]);

    const actionsDisabled = disabled || formex.isSubmitting || (status === "existing" && !formex.dirty) || Boolean(disabledProp);

    // The record's title is resolved by the container that renders the identity
    // bar (see `useEntityDisplayTitle`), not here — the form no longer draws a
    // heading of its own.

    // A form that saves itself writes an edit within seconds: it is one to
    // warn about once a save of it was refused, and until one lands. So is
    // one a field holds back, which no autosave writes.
    const modified = formex.dirty && (!autoSave || saveFailed || holdsBackEdit);

    // Leaving the form writes the edit. Closing the page does not.
    const autoSaveDue = Boolean(autoSave) && formex.dirty;
    useEffect(() => autoSaveDue ? trackUnsavedWrite() : undefined, [autoSaveDue]);

    // An edit a field holds back is one, whatever the values say: they went
    // back to the stored ones, or an autosave of the rest of them landed.
    useEffect(() => {
        if (pendingEdits.isHolding() && !formex.dirty) formex.setDirty(true);
    }, [formex.dirty, holdsBackEdit, pendingEdits]);

    useEffect(() => {
        onValuesModified?.(modified, formex.values);
    }, [modified, landings]);

    useEffect(() => {
        if (!formex.dirty) setSaveFailed(false);
    }, [formex.dirty]);

    // Default no-op unique field validator — always passes
    const defaultUniqueFieldValidator: CustomFieldValidator = useCallback(async () => true, []);

    const uniqueFieldValidator: CustomFieldValidator = useMemo(() => {
        if (uniqueFieldValidatorProp) {
            return uniqueFieldValidatorProp as CustomFieldValidator;
        }
        return defaultUniqueFieldValidator;
    }, [uniqueFieldValidatorProp, defaultUniqueFieldValidator]);

    const customizationController = useCustomizationController();
    const { t } = useTranslation();

    async function validationErrorsFor(values: M): Promise<Record<string, string>> {
        const properties = validationPropertiesFor(values);
        const result = await getEntitySchema(entityId, properties, uniqueFieldValidator, t).safeParseAsync(values);
        const errors: Record<string, string> = result.success ? {} : zodToFormErrors(result.error);
        // `validation.unique` asks the data source, so it runs here — on
        // submit — and only for values this edit changed that are otherwise
        // valid. It was built and threaded through, and never called.
        const notUnique = await uniqueValueErrors({
            properties,
            values,
            storedValues: status === "existing" ? entity?.values : undefined,
            entityId,
            errors,
            validator: uniqueFieldValidator,
            t
        });
        return { ...errors, ...notUnique };
    }

    /**
     * What the save is judged against: the properties as the form shows them
     * for these values — `dynamicProps` and `conditions` applied — and only
     * the ones the user can change. Built per call because both depend on the
     * values being judged.
     */
    function validationPropertiesFor(values: M) {
        const properties = resolvePropertiesForValidation<M>({
            properties: collection.properties,
            isNew: status === "new" || status === "copy",
            values,
            previousValues: baseInitialValues as Partial<M>,
            path,
            entityId,
            propertyConfigs: customizationController.propertyConfigs,
            authController
        });
        // A form that shows some of the fields judges those: an error on one
        // it does not show would block the save with nothing to fix. A
        // layout's fields come and go (a tab), so it also judges every field
        // this edit changed or touched, mounted now or not: what it saves.
        const shown = shownFieldKeys();
        if (!shown) return properties;
        return propertiesOfFields(properties, customLayout !== undefined ? [...shown, ...editedFieldKeys(values)] : shown);
    }

    /** The top-level fields this edit changed from the baseline, or touched. */
    function editedFieldKeys(values: M): string[] {
        const baseline: Record<string, unknown> = baseInitialValues ?? {};
        const current: Record<string, unknown> = values;
        const changed = Object.keys(current).filter(key => !equal(current[key], baseline[key]));
        const touched = Object.entries(formex.touched)
            .filter(([, isTouched]) => isTouched)
            .map(([key]) => key.split("[")[0]);
        return [...changed, ...touched];
    }

    useOnAutoSave(autoSave, formex, lastSavedValues, save);

    /**
     * The record changed while the form was open: someone else saved it, and
     * the listener delivered the new version as a new baseline.
     *
     * An unmodified form follows it whole — formex does that. A modified one
     * keeps the edit, and formex keeps *everything* it holds: a property the
     * user never changed would still show the old value, differ from the new
     * stored one, and be written back by the next save, reverting the other
     * change without a word.
     *
     * So each top-level property that changed underneath is judged on its own,
     * against the baseline the form last followed. One the user has not changed
     * follows the record. One the user has changed keeps the edit — that is
     * what a save writes — and is marked as updated elsewhere, so the overwrite
     * is not a surprise.
     */
    useEffect(() => {
        const previous: Record<string, unknown> | undefined = followedBaseline.current;
        const next: Record<string, unknown> = baseInitialValues ?? {};
        followedBaseline.current = baseInitialValues;
        if (previous === undefined || previous === next) return;

        const current: Record<string, unknown> = formex.values;
        if (equal(previous, current)) return;

        const conflicts: Record<string, unknown> = {};
        const changedUnderneath = new Set([...Object.keys(previous), ...Object.keys(next)]);
        for (const key of changedUnderneath) {
            if (equal(previous[key], next[key])) {
                changedUnderneath.delete(key);
            } else if (equal(current[key], previous[key])) {
                formex.setFieldValue(key, next[key]);
            } else if (!equal(current[key], next[key])) {
                conflicts[key] = next[key];
            }
        }
        if (changedUnderneath.size === 0) return;

        setUnderlyingChanges(prev => {
            const updated = { ...prev };
            changedUnderneath.forEach(key => {
                if (key in conflicts) updated[key] = conflicts[key];
                else delete updated[key];
            });
            return updated;
        });
    }, [baseInitialValues]);

    const shownCollection = useMemo(
        () => fieldsProp ? collectionShowing(collection, fieldsProp) : collection,
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `fields` is an inline array at most call sites: its contents, not its identity
        [collection, fieldsProp?.join(",")]);
    const formFieldKeys = getFormFieldKeys(shownCollection, fieldsProp);

    const layout = useMemo(() => resolveFormLayout({
        collection: shownCollection,
        fieldKeys: formFieldKeys,
        status
    }), [shownCollection, formFieldKeys.join(","), status]);

    const formElementRef = useRef<HTMLFormElement>(null);
    const heldFocus = useFocusOverSave(formElementRef, formex.isSubmitting);
    const keepFocusOverCreate = useFocusOverCreate(formElementRef, heldFocus, path, entityId);
    // Measured, not a breakpoint: the rail holds fields the resolver moved
    // out of the column, so when it cannot be shown they have to come back.
    const railVisible = useRailVisible(formElementRef);
    const generatedFields = !Builder && customLayout === undefined;
    const showRail = generatedFields && layout.hasRail && railVisible && !compact;

    // Collapsed sections are per-section-key so a renamed title keeps its state,
    // and initial state comes from the config rather than being forced open.
    const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
        () => new Set(layout.sections.filter(s => s.collapsed).map(s => s.key))
    );
    const toggleSection = useCallback((key: string) => {
        setCollapsedSections(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    }, []);

    const errorKeys = useMemo(
        () => new Set(formex.submitCount > 0 ? Object.keys(formex.errors) : []),
        [formex.errors, formex.submitCount]
    );

    // Autofocus lands on the first field the user can actually type into. Tracked
    // across the whole layout rather than per section, so a collapsed leading
    // group does not steal it.
    const autoFocusKey = useMemo(() => {
        if (status !== "new" && status !== "copy") return undefined;
        if (!generatedFields) return undefined;
        const ordered = [...layout.sections.flatMap(s => s.fields), ...layout.sidebar];
        return ordered.find(field => {
            const property = collection.properties?.[field.key];
            return property ? !isFieldDisabled(field.key, property) : false;
        })?.key;
    }, [layout, collection, status, disabledProp, lockedPropertyKeys, generatedFields]);

    /** Every rule that disables a field. A save under way is not one. */
    function isFieldDisabled(key: string, property: NonNullable<typeof collection.properties[string]>): boolean {
        const isNew = status === "new" || status === "copy";
        const isStringOrNumber = property.type === "string" || property.type === "number";
        const isIdAndAuto = isStringOrNumber && "isId" in property && typeof property.isId === "string" && property.isId !== "manual";
        return Boolean(
            disabledProp
            || isReadOnly(property)
            || isDisabled(property)
            || (!isNew && "isId" in property && Boolean(property.isId))
            || (isNew && isIdAndAuto)
            || (isNew && lockedPropertyKeys?.includes(key))
        );
    }

    // The fields a `<FormField>` has drawn, counted: one key can be drawn
    // twice. Read at validation time from the ref; the version re-renders the
    // form when a field comes or goes, for the create-time check below.
    const registeredFields = useRef(new Map<string, number>());
    const [registeredVersion, setRegisteredVersion] = useState(0);
    const registerField = useCallback((key: string) => {
        const registered = registeredFields.current;
        registered.set(key, (registered.get(key) ?? 0) + 1);
        setRegisteredVersion(v => v + 1);
        return () => {
            const count = (registered.get(key) ?? 1) - 1;
            if (count > 0) registered.set(key, count); else registered.delete(key);
            setRegisteredVersion(v => v + 1);
        };
    }, []);

    /**
     * The fields this form shows, when it shows some and not all: the ones a
     * `layout`'s `<FormField>`s draw, or the ones `fields` names. Undefined
     * for the generated form of every field, which judges them all.
     */
    function shownFieldKeys(): string[] | undefined {
        if (customLayout !== undefined) return [...registeredFields.current.keys()];
        if (fieldsProp) return layoutFieldKeys(layout);
        return undefined;
    }

    /**
     * What a new record needs that this form will not ask for: a required
     * field it does not show, opening empty — no default, no value handed in,
     * not filled by the server or the database (the validation properties
     * already relax those on create). Such a form can only fail to save, so
     * it says so when it opens.
     */
    const openingValues = (initialModifiedValues ?? baseInitialValues) as Partial<M>;
    const unshownRequired: { key: string, label: string }[] = useMemo(() => {
        if (status !== "new" && status !== "copy") return [];
        const shown = shownFieldKeys();
        if (!shown) return [];
        const shownSet = new Set(shown);
        const judged = resolvePropertiesForValidation<M>({
            properties: collection.properties,
            isNew: true,
            values: openingValues,
            previousValues: baseInitialValues as Partial<M>,
            path,
            entityId,
            propertyConfigs: customizationController.propertyConfigs,
            authController
        });
        return Object.entries(judged)
            .filter(([key, property]) => property.validation?.required
                && !shownSet.has(key)
                && !isGeneratedId(property)
                && isEmptyValue(openingValues[key])
                && !(openingValues[key] === "" && blankTextOf(property) === ""))
            .map(([key, property]) => ({ key, label: property.name ?? key }));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `shownFieldKeys` reads the registered fields, which `registeredVersion` counts
    }, [status, customLayout === undefined, layout, registeredVersion, collection, openingValues, path, entityId, customizationController.propertyConfigs, authController]);

    function unshownRequiredErrors(): Record<string, string> {
        if (unshownRequired.length === 0) return {};
        const message = t("form_required_fields_not_shown", { fields: unshownRequired.map(f => f.label).join(", ") });
        return Object.fromEntries(unshownRequired.map(({ key }) => [key, message]));
    }

    /**
     * The field for a key: as the generated layout places it, when it holds
     * the key, else at the property's declared span.
     */
    const fieldFor = useCallback((key: string): ResolvedFormField | undefined => {
        const placed = [...layout.sections.flatMap(s => s.fields), ...layout.sidebar].find(f => f.key === key);
        if (placed) return placed;
        const property = collection.properties?.[key];
        if (property) return { key, span: property.admin?.span ?? 4, additional: false };
        if (collection.additionalFields?.some(f => f.key === key)) return { key, span: 4, additional: true };
        return undefined;
    }, [layout, collection]);

    // Read through a ref so the fields' context keeps its identity; its inputs
    // are among the context's dependencies all the same.
    const isFieldDisabledRef = useRef(isFieldDisabled);
    isFieldDisabledRef.current = isFieldDisabled;
    const stableIsFieldDisabled = useCallback(
        (key: string, property: CollectionProperty) => isFieldDisabledRef.current(key, property),
        []);

    const fieldsContext: FormFieldsContextValue = useMemo(() => ({
        collection: collection as AdminCollection<Record<string, unknown>>,
        path,
        entityId,
        entity: entity as AdminRow<Record<string, unknown>> | undefined,
        status,
        fieldContext: fieldContext as FormContext<Record<string, unknown>>,
        previousValues: baseInitialValues as Partial<Record<string, unknown>>,
        underlyingChanges,
        autoSave: Boolean(autoSave),
        autoFocusKey,
        fieldSize: compact ? "medium" : "large",
        isFieldDisabled: stableIsFieldDisabled,
        renderField: renderFormField,
        fieldFor,
        register: registerField
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `isFieldDisabled` reads `disabledProp` and `lockedPropertyKeys` through its ref
    }), [collection, path, entityId, entity, status, fieldContext, baseInitialValues, underlyingChanges, autoSave, autoFocusKey, compact, stableIsFieldDisabled, fieldFor, registerField, disabledProp, lockedPropertyKeys]);

    const domScope = domScopeFromId(useId());

    const formFields = () => {

        // Your own arrangement of `<FormField>`s, rendered inside the form so
        // they bind to it and an error scrolls to them.
        if (customLayout !== undefined) {
            // Spaced as the generated fields are, so `<FormField>`s laid out
            // as siblings do not touch; a layout in a container of its own is
            // one child, and keeps its own spacing.
            return <div className={cls("flex flex-col", compact ? "gap-4" : "gap-6")}>{customLayout}</div>;
        }

        if (Builder) {
            // Its own boundary: a Builder is usually a lazy chunk, and without
            // one, loading it suspends the nearest boundary above the record
            // view — which takes the identity bar down with the form.
            return <Suspense fallback={<CircularProgressCenter/>}>
                {renderBuilder(Builder, {
                    collection,
                    parentCollectionSlugs,
                    parentRowIds,
                    row,
                    id: entity ? String(entity.id) : undefined,
                    modifiedValues: formex.values,
                    formContext
                })}
            </Suspense>;
        }

        const sections = showRail || !layout.sidebar.length
            ? layout.sections
            : [
                ...layout.sections,
                // Trailing, not leading. Beside the column these read as
                // peripheral; stacked above it they pushed the record's own name
                // below its status, which is the wrong thing to meet first.
                // Settings come after the content they apply to.
                {
                    key: "__rail",
                    title: t("settings_heading"),
                    collapsible: false,
                    collapsed: false,
                    fields: layout.sidebar
                }
            ];

        return <>
            <FormSections
                sections={sections}
                collapsed={collapsedSections}
                onToggle={toggleSection}
                errorKeys={errorKeys}/>

            {/* Folded back with the rail's fields, and for the same reason. The
                rail renders only where it has been measured to fit, so on the
                split pane, the side panel and the dialog this block was dropped
                outright and the record's id was nowhere on screen but the
                truncated chip in the bar. */}
            {!showRail && !compact && layout.showRecordMeta && status === "existing" && entity && (
                <div className={cls("mt-8 pt-5 border-t max-w-sm", defaultBorderMixin)}>
                    <RowMeta entity={entity as AdminRow<Record<string, unknown>>}/>
                </div>
            )}
        </>;
    };

    const formRef = useRef<HTMLDivElement>(null);

    const hasFormErrors = Object.keys(formex.errors).length > 0 && formex.submitCount > 0;

    const predatingViolationLines = useMemo(
        () => errorLines(predatingViolations, collection.properties),
        [predatingViolations, collection.properties]
    );

    const formView = <ErrorBoundary>
        <>
            {beforeFields}

            {/* The title, the `path/id` chip and the 72px gap under them used to
                live here — 219px above the first field, carrying nothing, and
                scrolling the record's identity away on the first wheel click.
                It is now in the persistent bar, where it stays put. */}

            {!entity?.values && initialStatus === "existing" &&
                <Alert color={"warning"} size={"small"} outerClassName={"w-full mb-4 text-xs"}>
                    {t("entity_does_not_exist")}
                </Alert>}

            {children}

            {hasRowId(initialEntityId) && !entity && initialStatus !== "new" && <Alert color={"info"} size={"small"}>
                {t("entity_does_not_exist")}
            </Alert>}

            {hasFormErrors && <Alert color={"error"} size={"small"} outerClassName={"w-full mt-2 mb-4"}>
                {t("fix_errors_before_saving")}
            </Alert>}

            {unshownRequired.length > 0 &&
                <Alert color={"error"} size={"small"} outerClassName={"w-full mt-2 mb-4"}>
                    {t("form_required_fields_not_shown", { fields: unshownRequired.map(f => f.label).join(", ") })}
                </Alert>}

            {predatingViolationLines.length > 0 &&
                <Alert color={"warning"} size={"small"} outerClassName={"w-full mt-2 mb-4"}>
                    <Typography variant={"caption"} component={"div"}>
                        {t("form_predating_rule_violations")}
                    </Typography>
                    <ul className={"list-disc pl-5 mt-1"}>
                        {predatingViolationLines.map(({ path: errorPath, label, message }) =>
                            <li key={errorPath}><Typography variant={"caption"}>{`${label}: ${message}`}</Typography></li>)}
                    </ul>
                </Alert>}

            {formContext && <>
                <div ref={formRef}>
                    {formFields()}
                    <ErrorFocus containerRef={formRef}/>
                </div>
            </>}

            {afterFields}

            <Dialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen} maxWidth={"sm"}>
                <DialogTitle>{status === "existing" ? t("discard_changes_question") : t("clear_form")}</DialogTitle>
                <DialogContent>
                    <Typography>
                        {status === "existing"
                            ? t("discard_changes_undoable")
                            : t("clear_form_undoable")}
                    </Typography>
                </DialogContent>
                <DialogActions>
                    <Button variant={"text"} onClick={() => setDiscardDialogOpen(false)}>
                        {t("cancel")}
                    </Button>
                    <Button variant={"filled"} color={"error"} onClick={() => {
                        setDiscardDialogOpen(false);
                        discard(formex, status, baseInitialValues);
                    }}>
                        {status === "existing" ? t("discard") : t("clear")}
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    </ErrorBoundary>;

    useEffect(() => {
        if (hasRowId(entityId) && onIdChange)
            onIdChange(entityId);
    }, [entityId, onIdChange]);

    if (!collection || !path) {
        throw Error("INTERNAL: Collection and path must be defined in form context");
    }

    const formActionsProps: RowFormActionsProps = {
        collection,
        path,
        adminRow: entity,
        savingError,
        formex: formex as FormexController<Record<string, unknown>>,
        disabled: actionsDisabled,
        status,
        pluginActions: pluginActionsProp ?? [],
        openRowMode,
        showDefaultActions,
        navigateBack,
        formContext: formContext as FormContext<Record<string, unknown>>
    };
    const dialogActions = jsx(RowFormActionsComponent, withOldNames("RowFormActionsComponent", formActionsProps, ROW));

    return (
        <Formex value={formex}>
            <FormUploadsContext.Provider value={uploadTracker}>
            <FormPendingEditsContext.Provider value={pendingEdits}>
            <FormDomScopeContext.Provider value={domScope}>
            <FormFieldsContext.Provider value={fieldsContext}>
            <form
                ref={formElementRef}
                data-form-path={path}
                onSubmit={formex.handleSubmit}
                onReset={(e) => {
                    e.preventDefault();
                    if (formex.dirty) {
                        setDiscardDialogOpen(true);
                    } else {
                        formex.resetForm({ values: baseInitialValues as M });
                    }
                }}
                noValidate
                className={cls("@container/form flex-1 flex flex-col w-full min-h-0", className)}>

                {/* The actions bar is a sibling of this row rather than absolutely
                    positioned over it, so the scroll area ends where the bar
                    begins. As an overlay it hid the last field, and the bottom
                    padding that compensated was a guess at its height. */}
                <div className={"flex-1 min-h-0 flex flex-row w-full"}>

                    {/* Main column. Its own container scope, so a field's span
                        answers to the column it sits in rather than to the window —
                        the same form renders at four very different widths. */}
                    {/* `items-start`: the column is a flex item, so without it the cross-axis
                        default stretches it to the scroller's height. Its content then
                        overflows its own box and the bottom padding sits at the bottom of
                        the *viewport* instead of after the last field — which is why the
                        form appeared to have no padding however large `pb-*` grew. */}
                    <div className={"flex-1 min-w-0 overflow-y-auto flex justify-center items-start"}>
                        <div
                            id={domScope}
                            className={cls(
                                // Two rules widen the column, and they answer to
                                // different things on purpose. `@7xl/form` measures
                                // the form itself: full screen on a laptop is ~1400px
                                // of form, which after the 304px rail leaves room for
                                // the wider column with real gutters either side — and
                                // it stays 768 in the split pane and the side panel,
                                // which never get that wide. `2xl` is the older
                                // viewport rule, kept so a panel on a large monitor
                                // does not get *narrower* than it is today.
                                "@container/col w-full max-w-3xl @7xl/form:max-w-4xl 2xl:max-w-4xl flex flex-col",
                                compact
                                    ? "pt-3 pb-4 px-3"
                                    : openRowMode === "dialog"
                                        ? "pt-5 pb-8 px-6 sm:px-8"
                                        : "pt-6 pb-12 px-5 sm:px-8"
                            )}>

                            {manualApplyLocalChanges && hasLocalChanges && localChangesCacheKey &&
                                <div className={"flex justify-end mb-3"}>
                                    <LocalChangesMenu<M>
                                        cacheKey={localChangesCacheKey}
                                        properties={collection.properties}
                                        cachedData={localChangesData as Partial<M>}
                                        formex={formex}
                                        onClearLocalChanges={() => {
                                            setLocalChangesCleared(true);
                                            onClearLocalChanges?.();
                                        }}
                                    />
                                </div>}

                            {formView}

                        </div>
                    </div>

                    {showRail && <FormRail
                        fields={layout.sidebar}
                        showRecordMeta={layout.showRecordMeta && status === "existing"}
                        entity={entity as AdminRow<Record<string, unknown>> | undefined}/>}
                </div>

                {dialogActions}

            </form>
            </FormFieldsContext.Provider>
            </FormDomScopeContext.Provider>
            </FormPendingEditsContext.Provider>
            </FormUploadsContext.Provider>

        </Formex>
    );
}

/** Every field a resolved layout places, in the column and in the rail. */
function layoutFieldKeys(layout: ResolvedFormLayout): string[] {
    return [...layout.sections.flatMap(section => section.fields), ...layout.sidebar].map(field => field.key);
}

/** An id the data source or the database generates, which no form asks for. */
function isGeneratedId(property: Property): boolean {
    return "isId" in property && typeof property.isId === "string" && property.isId !== "manual";
}

function isEmptyValue(value: unknown): boolean {
    return value === undefined || value === null || value === ""
        || (Array.isArray(value) && value.length === 0);
}

/** Values the form held, with the baseline they were an edit of. */
interface SentValues<M> {
    values: M;
    baseline: M;
}

/** A save that was stored. */
interface Landed<M extends Record<string, unknown>> {
    saved: AdminRow<M>;
    /** What the record holds by then: as it was saved, or as someone changed it since. */
    values: M;
}

/** A Save pressed while another was under way. */
interface WaitingSave<M extends Record<string, unknown>> {
    values: M;
    formValues: M;
    ofForm: boolean;
    reportAs: RowStatus | undefined;
    settled: {
        resolve: (landed: Landed<M> | undefined) => void,
        reject: (error: unknown) => void
    }[];
}

/** The touched fields whose value is another than the one that was sent. */
function touchedSince(touched: Record<string, boolean>, sent: Record<string, unknown>, current: Record<string, unknown>): Record<string, boolean> {
    return Object.fromEntries(Object.entries(touched).filter(([key]) => !equal(getIn(sent, key), getIn(current, key))));
}

function useOnAutoSave<M extends Record<string, unknown>>(autoSave: undefined | boolean, formex: FormexController<M>, lastSavedValues: React.MutableRefObject<RowValues<M> | undefined>, save: (values: RowValues<M>, options: { auto: boolean }) => Promise<AdminRow<M> | void>) {
    useEffect(() => {
        if (!autoSave) return;
        if (formex.values && !equal(formex.values, lastSavedValues.current)) {
            save(formex.values, { auto: true });
        }
    }, [autoSave, formex.values]);
}

/**
 * A nested error map — the shape `zodToFormErrors` builds — as one line per
 * failing field, labelled with the property's name.
 */
function errorLines(
    errors: Record<string, unknown>,
    properties: Properties
): { path: string; label: string; message: string }[] {
    const lines: { path: string; label: string; message: string }[] = [];
    const walk = (value: unknown, path: string[], label: string[], props: Properties | undefined) => {
        if (typeof value === "string") {
            lines.push({ path: path.join("."), label: label.join(" › "), message: value });
            return;
        }
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
            const property = props?.[key] as Property | undefined;
            const childProps = property?.type === "map" ? property.properties as Properties | undefined : undefined;
            walk(child, [...path, key], [...label, property?.name ?? key], childProps);
        }
    };
    walk(errors, [], [], properties);
    return lines;
}
