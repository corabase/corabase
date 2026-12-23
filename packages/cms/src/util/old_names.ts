/**
 * The names the members of what the panel takes and hands over had before,
 * each to the one it has now: for `readRenamedProps` and `withOldNames`.
 * The slots' are `SLOT_OLD_NAMES` in `@corabase/app`.
 */
export const PARENT_ROW_IDS = { parentEntityIds: "parentRowIds" } as const;
export const ROW_COUNT = { collectionEntitiesCount: "rowCount" } as const;
export const COLLECTION_ACTIONS = { ...PARENT_ROW_IDS, ...ROW_COUNT } as const;
export const ROW = { entity: "row" } as const;
export const ROW_ID = { entityId: "rowId" } as const;
/** Of a record's own view, by its id and its parents'. */
export const RECORD_ADDRESS = { ...ROW_ID, ...PARENT_ROW_IDS } as const;
export const ROW_FORM = { ...PARENT_ROW_IDS, EntityFormActionsComponent: "RowFormActionsComponent" } as const;
export const CLICKED = { onEntityClick: "onRowClick" } as const;
export const CLICKED_AND_HIGHLIGHTED = { ...CLICKED, highlightedEntities: "highlightedRows" } as const;
export const COLLECTION_VIEW = { ...PARENT_ROW_IDS, selectedEntityId: "selectedRowId" } as const;
