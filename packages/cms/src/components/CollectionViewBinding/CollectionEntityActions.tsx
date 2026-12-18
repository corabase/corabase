import type { AdminCollection, RowAction, RowActionClickProps, AdminSelectionController } from "@corabase/cms-types";
import { AdminRow } from "@corabase/cms-types";
import React, { useCallback, useContext } from "react";
import { getIcon, useTranslation } from "@corabase/app";
import { IconButton, Menu, MenuItem, MoreVerticalIcon, Separator, Tooltip } from "@corabase/ui";
import { useAdminContext } from "../../hooks/useAdminContext";
import { rowActionName, placeEntityActions, resolveRowActionState } from "../../util/entity_actions";
import { ActionMenuLabel } from "../common/ActionMenuLabel";
import { rowOfAdminRow, selectionControllerOf } from "@corabase/app";
import type { OpenRowMode } from "../../util/view_mode";
import { RowActionsSlot } from "./RowActions";

/**
 * What a card's actions are built from: the actions a row of this collection
 * has, and what the table hands an action it runs.
 */
export type EntityActionsScope<M extends Record<string, unknown> = Record<string, unknown>> = {
    getActions: (entity: AdminRow<M>) => RowAction[];
    collection: AdminCollection<M>;
    path: string;
    openRowMode: OpenRowMode;
    selectionController?: AdminSelectionController<M>;
    onCollectionChange: () => void;
    highlightRow: (id: string | number) => void;
    unhighlightRow: () => void;
};

/**
 * Reaches the card's actions through context, not through the card's props:
 * the grid and the board draw memoised cards, and a scope that changes with
 * the selection would redraw every one of them.
 */
export const EntityActionsScopeContext = React.createContext<EntityActionsScope | null>(null);

/**
 * The actions of one record on a card or a kanban card, placed as a table row
 * places them: `collapsed: false` ones as buttons, the rest in a menu — the
 * collection's own, then Copy, then Delete apart. Edit is left out: clicking
 * the card is what opens it.
 */
function CollectionEntityActions({ entity }: { entity: AdminRow<Record<string, unknown>> }) {
    const scope = useContext(EntityActionsScopeContext);
    const context = useAdminContext();
    const { t } = useTranslation();
    const stopPropagation = useCallback((event: React.MouseEvent) => event.stopPropagation(), []);
    if (!scope) return null;

    const actions = scope.getActions(entity).filter(action => action.key !== "edit");
    const rowActions = <RowActionsSlot entity={entity} collection={scope.collection} path={scope.path}/>;
    if (actions.length === 0) return rowActions;

    const placed = placeEntityActions(actions);
    const clickProps: RowActionClickProps<Record<string, unknown>> = {
        view: "collection",
        row: rowOfAdminRow(entity, scope.collection),
        id: String(entity.id),
        path: scope.path,
        collection: scope.collection,
        context,
        sidePanelController: context.sidePanelController,
        selectionController: scope.selectionController
            ? selectionControllerOf(scope.selectionController, scope.collection, scope.path)
            : undefined,
        highlightRow: scope.highlightRow,
        unhighlightRow: scope.unhighlightRow,
        onCollectionChange: scope.onCollectionChange,
        openRowMode: scope.openRowMode
    };

    // Only keep *enabled* inline actions on the card surface; disabled ones
    // stay available inside the overflow menu (with their reason) instead of
    // stamping dead dimmed icons onto every card.
    const enabledInline: RowAction[] = [];
    const disabledInline: RowAction[] = [];
    for (const action of placed.inline) {
        const { enabled } = resolveRowActionState(action, clickProps);
        if (enabled) enabledInline.push(action);
        else disabledInline.push(action);
    }
    const ownMenuGroup = [...disabledInline, ...placed.own];
    const collapsedGroups = [ownMenuGroup, placed.generic, placed.destructive].filter(group => group.length > 0);

    return (
        <div className="flex items-center gap-0.5 shrink-0" onClick={stopPropagation}>
            {rowActions}
            {enabledInline.map((action, index) => {
                const name = rowActionName(action, t);
                return (
                    <Tooltip key={action.key ?? index} title={name} asChild={true}>
                        <IconButton
                            aria-label={name}
                            size="smallest"
                            onClick={(event: React.MouseEvent) => {
                                event.stopPropagation();
                                action.onClick(clickProps);
                            }}>
                            {getIcon(action.icon, undefined, undefined, "smallest")}
                        </IconButton>
                    </Tooltip>
                );
            })}
            {collapsedGroups.length > 0 &&
                <Menu
                    align="end"
                    trigger={<IconButton aria-label={t("more_actions")} size="smallest">
                        <MoreVerticalIcon size={14}/>
                    </IconButton>}>
                    {collapsedGroups.map((group, groupIndex) => (
                        <React.Fragment key={groupIndex}>
                            {groupIndex > 0 && <Separator orientation={"horizontal"}/>}
                            {group.map((action, index) => {
                                const { enabled, disabledReason } = resolveRowActionState(action, clickProps);
                                return <MenuItem
                                    key={action.key ?? index}
                                    disabled={!enabled}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        action.onClick(clickProps);
                                    }}>
                                    {getIcon(action.icon, undefined, undefined, "smallest")}
                                    <ActionMenuLabel name={rowActionName(action, t)} disabledReason={disabledReason}/>
                                </MenuItem>;
                            })}
                        </React.Fragment>
                    ))}
                </Menu>}
        </div>
    );
}

/**
 * Draws a record's actions where a card puts them. One function for the life
 * of the module, so a memoised card is never redrawn for a new one.
 */
export function renderCollectionEntityActions(entity: AdminRow<Record<string, unknown>>): React.ReactNode {
    return <CollectionEntityActions entity={entity}/>;
}
