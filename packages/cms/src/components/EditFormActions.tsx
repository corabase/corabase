

import type { FormContext } from "../types/fields";
import type { RowAction, RowActionClickProps, SidePanelController, AdminCollection } from "@corabase/cms-types";
import React, { useMemo } from "react";
import { CorabaseContext, AdminRow } from "@corabase/cms-types";
import type { RowFormActionsProps } from "../types/components/EntityFormActionsProps";
import { copyRowAction, deleteRowAction, unlinkRowAction } from "./common/default_entity_actions";
import { rowActionName, mergeRowActions, resolveRowActionState } from "../util/entity_actions";
import { resolveRowAction } from "../util/resolutions";
import { refusalReason } from "../util/error_reason";
import { rowOfAdminRow } from "@corabase/app";
import { Button, CircularProgress, cls, defaultBorderMixin, DialogActions, IconButton, LoadingButton, Tooltip, Typography } from "@corabase/ui";
import { AlertCircleIcon, iconSize } from "@corabase/ui";
import {
    useCustomizationController,
    useSnackbarController,
    useTranslation
} from "@corabase/app";
import { SideDialogController, useSideDialogContext } from "./SideDialogs";
import { FormexController } from "@corabase/forms";
import { ErrorTooltip } from "@corabase/app";
import { usePermissions } from "@corabase/app";
import { getIcon } from "@corabase/app";
import { useAdminContext } from "../hooks/useAdminContext";
import { useChildViewSource } from "../hooks/useChildViewSource";
import { readRenamedProps } from "@corabase/cms-types";

/** The names its props had before. */
const ROW = { entity: "adminRow" } as const;

/**
 * The entity form's footer.
 *
 * It used to render in two shapes: this footer, and a `w-80 2xl:w-96` sticky
 * side rail carrying the same Save and Discard above several hundred pixels of
 * nothing. The rail is gone, and Save/Discard have moved to the identity bar
 * where they stay visible while the form scrolls, with the record's actions,
 * the plugins' and "save and close" — so with `showDefaultActions={false}` this
 * renders only why a save was refused.
 */
export function EditFormActions(given: RowFormActionsProps) {
    const {
        collection,
        path,
        adminRow: entity,
        savingError,
        formex,
        disabled,
        status,
        pluginActions,
        openRowMode,
        showDefaultActions = true,
        navigateBack,
        formContext
    } = readRenamedProps<RowFormActionsProps>("form.action-bar", given, ROW);

    const { canCreate, canDelete } = usePermissions();
    const context = useAdminContext();
    const sidePanelController = context.sidePanelController;
    const sideDialogContext = useSideDialogContext();
    const customizationController = useCustomizationController();
    const { t } = useTranslation();

    // Rows shared through a junction: the delete button here removes the
    // link, because that is what the server does for this path.
    const childViewSource = useChildViewSource(path);
    const isLinkedChildView = childViewSource?.kind === "relation" && childViewSource.mode === "linked";

    const rowActions = useMemo((): RowAction[] => {
        const customEntityActions = (collection.rowActions ?? [])
            .map(action => resolveRowAction(action, customizationController.rowActions))
            .filter(Boolean) as RowAction[];
        const createEnabled = canCreate(collection, path);
        const deleteEnabled = entity ? canDelete(collection, path, entity.values) : false;
        const disableActions = collection.disableDefaultActions ?? [];
        const actions: RowAction[] = [];
        if (createEnabled && !disableActions.includes("copy"))
            actions.push(copyRowAction);
        if (deleteEnabled && !disableActions.includes("delete"))
            actions.push(isLinkedChildView ? unlinkRowAction : deleteRowAction);
        if (customEntityActions)
            return mergeRowActions(actions, customEntityActions);
        return actions;
    }, [canCreate, canDelete, collection, path, customizationController.rowActions?.length, entity, collection.disableDefaultActions, isLinkedChildView]);

    // Record actions stay in the footer whether or not the bar carries Save;
    // they are things you do *to* the record, not ways to leave the form.
    const formActions = rowActions.filter(a => a.includeInForm === undefined || a.includeInForm);

    return buildBottomActions({
        savingError,
        entity,
        formActions,
        collection,
        context,
        sidePanelController,
        disabled,
        status,
        sideDialogContext,
        pluginActions,
        openRowMode,
        navigateBack,
        formContext,
        formex,
        t,
        showDefaultActions
    });
}

type ActionsViewProps<M extends Record<string, unknown>> = {
    savingError: Error | undefined,
    entity: AdminRow<M> | undefined,
    formActions: RowAction[],
    collection: AdminCollection,
    context: CorabaseContext,
    sidePanelController: SidePanelController,
    disabled: boolean,
    status: "new" | "existing" | "copy",
    sideDialogContext: SideDialogController,
    pluginActions?: React.ReactNode[],
    openRowMode?: "side_panel" | "full_screen" | "split" | "dialog";
    navigateBack: () => void;
    formContext: FormContext,
    formex: FormexController<Record<string, unknown>>;
    t: (key: string, vars?: Record<string, string | number>) => string;
    showDefaultActions: boolean;
    className?: string;
};

function buildBottomActions<M extends Record<string, unknown>>({
    savingError,
    entity,
    formActions,
    collection,
    context,
    sidePanelController,
    disabled,
    status,
    sideDialogContext,
    pluginActions,
    openRowMode,
    navigateBack,
    formContext,
    formex,
    t,
    showDefaultActions,
    className
}: ActionsViewProps<M>) {

    const hasErrors = Object.keys(formex.errors).length > 0 && formex.submitCount > 0;
    // "Save and close" only means something where there is something to close.
    const canClose = openRowMode === "side_panel" || openRowMode === "dialog";
    const showBackToDetail = collection.defaultRowAction === "view" && status === "existing";

    // When the container carries the actions — the entity view's identity bar
    // does — this renders nothing at all. A full-width bar holding a copy icon
    // and a delete icon is the same waste as the side rail it replaced: the
    // record actions moved into the bar's overflow menu, and Save, Discard and
    // "save and close" are buttons up there too.
    // A refusal is the one thing the bar does not show.
    if (!showDefaultActions) {
        return savingError
            ? <DialogActions className={className} position={"sticky"}>
                <Typography color={"error"}>{refusalReason(savingError, collection.properties, t)}</Typography>
            </DialogActions>
            : null;
    }

    return <DialogActions
        className={className}
        // In normal flow at the foot of the form column, not overlaying it.
        position={"sticky"}>
        {savingError &&
            <div className="text-right">
                <Typography color={"error"}>{refusalReason(savingError, collection.properties, t)}</Typography>
            </div>
        }

        {formActions.length > 0 && <div className="grow flex overflow-auto no-scrollbar">
            {formActions.map((action, index) => {

                const props = {
                    view: "form",
                    row: entity ? rowOfAdminRow(entity, collection) : undefined,
                    id: entity ? String(entity.id) : undefined,
                    // The slug, not the path a Firestore collection declares for
                    // its store: actions route, copy and delete by `path`, and
                    // the stored path can be another collection's slug.
                    path: collection.slug,
                    collection: collection,
                    context,
                    sidePanelController,
                    openRowMode,
                    navigateBack,
                    formContext
                } satisfies RowActionClickProps<Record<string, unknown>>;

                const { enabled: isEnabled, disabledReason } = resolveRowActionState(action, props);
                return (
                    <EntityActionButton
                        key={action.key ?? action.name ?? index}
                        action={action}
                        enabled={isEnabled}
                        disabledReason={disabledReason}
                        props={props}
                    />
                );
            })}
        </div>}

        {pluginActions}

        {hasErrors ?
            <ErrorTooltip title={t("this_form_has_errors")}>
                <AlertCircleIcon className="ml-4 text-red-500" size={iconSize.smallest}/>
            </ErrorTooltip> : null}

        {showBackToDetail && (
            <Button variant="text"
                color="primary"
                disabled={disabled}
                onClick={navigateBack}>
                {t("back_to_detail") ?? "Back to details"}
            </Button>
        )}

        <Button variant="text"
            color="primary"
            disabled={disabled || formex.isSubmitting}
            type="reset">
            {status === "existing" ? t("discard") : t("clear")}
        </Button>
        <Tooltip title={hasErrors ? (t("fix_errors_before_saving") ?? "Fix highlighted errors before saving") : undefined}>
            <Button variant={canClose ? "text" : "filled"}
                color="primary"
                type="submit"
                disabled={disabled || formex.isSubmitting}
                onClick={() => {
                    sideDialogContext.setPendingClose(false);
                }}>
                {status === "existing" && t("save")}
                {status === "copy" && t("create_copy")}
                {status === "new" && t("create")}
            </Button>
        </Tooltip>

        {canClose && <LoadingButton variant="filled"
            color="primary"
            type="submit"
            loading={formex.isSubmitting}
            disabled={disabled}
            onClick={() => {
                sideDialogContext.setPendingClose?.(true);
            }}>
            {status === "existing" && t("save_and_close")}
            {status === "copy" && t("create_copy_and_close")}
            {status === "new" && t("create_and_close")}
        </LoadingButton>}
    </DialogActions>;
}

function EntityActionButton({
    action,
    enabled,
    disabledReason,
    props
}: {
    action: RowAction,
    enabled: boolean,
    disabledReason?: string,
    props: RowActionClickProps<Record<string, unknown>>
}) {
    const snackbarController = useSnackbarController();
    const { t } = useTranslation();
    const name = rowActionName(action, t);
    const [loading, setLoading] = React.useState(false);
    return <Tooltip
        title={disabledReason ? `${name}: ${disabledReason}` : name}>
        <IconButton aria-label={name}
            disabled={!enabled}
            onClick={(event) => {
                console.debug("Executing action", action.key, props);
                try {
                    event.stopPropagation();
                    if (props.row) {
                        const onClick = action.onClick(props);
                        // If the action returns a promise, we can handle it
                        if (onClick instanceof Promise) {
                            setLoading(true);
                            onClick
                                .catch((error) => {
                                    console.error("Error executing action", action.key, error);
                                    snackbarController.open({
                                        message: t("error_executing_action", { message: error.message }),
                                        type: "error"
                                    })
                                })
                                .finally(() => setLoading(false));
                        } else {
                            snackbarController.open({
                                message: t("action_executed", { name }),
                                type: "success"
                            });
                        }

                    }
                } catch (e: unknown) {
                    console.error("Error executing action", action.key, e);
                    snackbarController.open({
                        message: t("error_executing_action", { message: e instanceof Error ? e.message : String(e) }),
                        type: "error"
                    });
                }
            }}>
            {loading ? <CircularProgress size={"smallest"}/> : getIcon(action.icon, undefined, undefined, "smallest")}
        </IconButton>
    </Tooltip>;
}
