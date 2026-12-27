
import type { FormContext } from "../types/fields";
import type { RowAction, AdminCollection } from "@corabase/cms-types";
import React from "react";
import { AdminRow } from "@corabase/cms-types";
import type { RowFormActionsProps } from "../types/components/EntityFormActionsProps";
import { getIcon, useTranslation } from "@corabase/app";
import { rowActionName } from "../util/entity_actions";
import { refusalReason } from "../util/error_reason";
import { rowOfAdminRow } from "@corabase/app";
import {
    AlertCircleIcon,
    Button,
    DialogActions,
    IconButton,
    LoadingButton,
    Tooltip,
    Typography
} from "@corabase/ui";
import { FormexController } from "@corabase/forms";
import { readRenamedProps } from "@corabase/cms-types";
import { ROW } from "../util/old_names";

/**
 * The form's own action bar.
 *
 * There used to be two variants: this one, and a `w-80 2xl:w-96` sticky rail
 * holding the same two buttons above several hundred pixels of nothing — a
 * fifth of a 1440px viewport reserved for a Save button. The rail is gone. When
 * the container supplies its own actions (the entity view's identity bar does)
 * it passes `showDefaultActions={false}`, and this renders only what the bar
 * cannot host: the saving error, plugin actions, and collection form actions.
 */
export function EntityFormActions(given: RowFormActionsProps) {
    const {
        path,
        collection,
        adminRow: entity,
        savingError,
        formex,
        disabled,
        status,
        pluginActions,
        openRowMode,
        navigateBack,
        formContext,
        showDefaultActions = true
    } = readRenamedProps<RowFormActionsProps>("form.action-bar", given, ROW);
    const { t } = useTranslation();

    return buildBottomActions({
        path,
        savingError,
        entity,
        collection,
        disabled,
        status,
        pluginActions,
        openRowMode,
        navigateBack,
        formContext,
        formex,
        showDefaultActions,
        t
    });
}

type ActionsViewProps<M extends Record<string, unknown>> = {
    path: string,
    savingError: Error | undefined,
    entity: AdminRow<M> | undefined,
    formActions?: RowAction[],
    collection: AdminCollection,
    disabled: boolean,
    status: "new" | "existing" | "copy",
    pluginActions?: React.ReactNode[],
    openRowMode?: "side_panel" | "full_screen" | "split" | "dialog";
    navigateBack: () => void;
    formContext: FormContext,
    formex: FormexController<Record<string, unknown>>;
    showDefaultActions: boolean;
    className?: string;
    /** Names the entity actions in the admin language. */
    t: (key: string, vars?: Record<string, string | number>) => string;
};

function buildBottomActions<M extends Record<string, unknown>>({
    savingError,
    entity,
    path,
    formActions,
    collection,
    disabled,
    status,
    pluginActions,
    openRowMode,
    navigateBack,
    formContext,
    formex,
    showDefaultActions,
    className,
    t
}: ActionsViewProps<M>) {

    const hasErrors = Object.keys(formex.errors).length > 0 && formex.submitCount > 0;
    const rowActions = entity ? (formActions ?? []) : [];
    const hasPluginActions = Boolean(pluginActions && (pluginActions as React.ReactNode[]).length > 0);

    // Nothing to show means no footer at all, rather than an empty bar pinned
    // over the last field. This is also what made `showDefaultActions` start
    // meaning something: it was accepted as a prop and then never read, so
    // passing `false` silently kept the buttons.
    if (!showDefaultActions && !savingError && !rowActions.length && !hasPluginActions) {
        return null;
    }

    return <DialogActions position={"sticky"} className={className}>
        {savingError &&
            <div className="text-right">
                <Typography color={"error"}>{refusalReason(savingError, collection.properties, t)}</Typography>
            </div>
        }
        {rowActions.length > 0 && <div className="grow flex overflow-auto no-scrollbar">
            {rowActions.map(action => (
                <IconButton aria-label={rowActionName(action, t)}
                    key={action.name}
                    onClick={(event: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
                        event.stopPropagation();
                        if (entity)
                            action.onClick({
                                view: "form",
                                row: rowOfAdminRow(entity, collection),
                                id: String(entity.id),
                                // The slug, not the stored path: see EditFormActions.
                                path: path ?? collection.slug,
                                collection: collection,
                                context: undefined,
                                sidePanelController: undefined,
                                openRowMode: openRowMode,
                                navigateBack,
                                formContext
                            });
                    }}>
                    {getIcon(action.icon, undefined, undefined, "smallest")}
                </IconButton>
            ))}
        </div>}
        {pluginActions}

        {showDefaultActions && <>
            <Button variant="text" disabled={disabled || formex.isSubmitting}
                color={"primary"}
                type="reset">
                {status === "existing" ? t("discard") : t("clear")}
            </Button>
            <Tooltip title={hasErrors ? t("fix_errors_before_saving") : undefined}>
                <LoadingButton variant={"filled"}
                    color="primary"
                    type="submit"
                    loading={formex.isSubmitting}
                    disabled={disabled || formex.isSubmitting}
                    startIcon={hasErrors ? <AlertCircleIcon/> : undefined}>
                    {status === "existing" && t("save")}
                    {status === "copy" && t("create_copy")}
                    {status === "new" && t("create")}
                </LoadingButton>
            </Tooltip>
        </>}

    </DialogActions>;
}
