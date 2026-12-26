import type React from "react";
import { jsx } from "react/jsx-runtime";
import { withOldNames } from "@corabase/cms-types";
import { adminRowClickOf, type RowClickHandler } from "../util/entity_row";

const PARENTS = { parentEntityIds: "parentRowIds" } as const;
const ACTIONS = { ...PARENTS, collectionEntitiesCount: "rowCount" } as const;
const ROW = { entity: "adminRow" } as const;

/**
 * The names a slot's props had before, by slot. A contribution written against
 * them goes on working: it is handed both, and warned about the old one.
 */
export const SLOT_OLD_NAMES = {
    "collection.actions": ACTIONS,
    "collection.actions.start": ACTIONS,
    "collection.action-bar": ACTIONS,
    "collection.header.action": PARENTS,
    "collection.add-column": PARENTS,
    "collection.error": PARENTS,
    "collection.toolbar": PARENTS,
    "collection.widgets": PARENTS,
    "collection.empty-state": PARENTS,
    "collection.view": { ...PARENTS, selectedEntityId: "selectedRowId" },
    "collection.table": { onEntityClick: "onRowClick", highlightedEntities: "highlightedRows" },
    "collection.card": ROW,
    "kanban.setup": PARENTS,
    "kanban.add-column": PARENTS,
    "form.actions": PARENTS,
    "form.actions.top": PARENTS,
    "form.before": PARENTS,
    "form.after": PARENTS,
    "form.action-bar": ROW,
    "row.form": { ...PARENTS, EntityFormActionsComponent: "RowFormActionsComponent" },
    "row.detail": { ...PARENTS, entityId: "rowId" },
    "row.preview": ROW
} as const;

const BY_SLOT: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map(Object.entries(SLOT_OLD_NAMES));

const isRowClick = (value: unknown): value is RowClickHandler => typeof value === "function";

/** One contribution to `slot`, rendered with the slot's props under their names and the ones they had before. */
export function renderContribution(
    slot: string,
    Component: React.ComponentType<Record<string, unknown>>,
    props: Record<string, unknown>
): React.ReactElement {
    // Not `<Component {...props}/>`: a spread in JSX is copied, and leaves the old names as plain values.
    return jsx(Component, withOldNames(slot, props, BY_SLOT.get(slot) ?? {}, {
        ...(isRowClick(props.onRowClick) && { onEntityClick: adminRowClickOf(props.onRowClick) })
    }));
}
