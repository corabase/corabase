# Row naming map (decision 8)

For WP6 "Row naming" in `docs/plans/API-LOCK-1.0.md`. This is a read-only analysis of the monorepo at `fd27f4edd8` and of a fresh `corabase/saas` clone at `8c2fb0f`.

**Francesco, 15 Dec:** renames ship without deprecated aliases. Each rename below lands in one commit together with every call site listed under "Call sites" (app/, templates, docs, skills, site, saas). The one exception is the MCP app module names, under "Stored values and wire names".

## Recount against the spec

| Spec says | Measured | Difference |
|---|---|---|
| 63 `Entity` names in `exports.txt` | **63** unique names that contain `Entity` with a capital E, in `@corabase/app` and `@corabase/cms`. That is 66 lines: `getEntityPreviewKeys` and `getEntityTitlePropertyKey` each appear in both packages, and `packEntityChanges` is in server-postgres. | **The spec missed 8.** They contain `entity` in lower case or `Entities` in the plural: `entityDisplayKey`, `entityOfRow`, `entitySelectionControllerOf` (app), and `downloadEntitiesExport`, `entityActionName`, `fetchAllEntitiesForExport`, `saveImportedEntities`, `DownloadEntitiesExportParams` (cms). |
| 9 `Record` names | **9**, all in cms: `RecordDetail`, `RecordForm`, `RecordMeta`, `updateRecord`, and the types `RecordDetailOptions`, `RecordDetailProps`, `RecordFormOptions`, `RecordFormProps`, `RecordPanelCollection` | Same count. server-postgres also has `readRecordedRequestRoles` and `recordRequestRoles`, but there "record" is a verb, so they are out of scope. |
| `cms-types` names not in `exports.txt` | **34** names in `packages/cms-types/dist/index.d.ts` contain Entity, listed with the TypeScript checker. One of them, `EntityAction`, is also re-exported by cms and counted above, so **33 are new**. None contains `Record`. | The spec gives no number. |
| `customizeTable` options | `openEntityMode` and `entityActions`, plus **4 siblings** of the same family: `defaultEntityAction`, `entityViews`, `hideFromEntityViews` and the field option `includeEntityLink` | The spec lists 2. |

In total the map has **119 renames**: 63 + 8 + 9 + 33 + 6.

## Recommendation: `RecordForm` and `RecordDetail` become `RowForm` and `RowDetail`

Rename them. Decision 8 picked Row because the SDK (`RowOf<T>`, `TableRow`), the schema (`InferRow`) and the hooks (`useRows`, `useRow`, `useRowWrites`) already say it. Keeping `Record` would freeze a second noun into the two primitives that 1.0 promises most visibly.

It is also cheap now. Nothing in app/, the templates or saas uses either name. Docs and skills use `RecordForm` in 16 English docs lines, 10 skills lines and 9 site lines, and `RecordDetail` in 8, 6 and 5. `updateRecord`, which goes with them, is used by the example app in 23 lines across 6 files and in 10 docs lines.

There is one catch. Both names are in the **MCP app module contract**: `packages/types/src/types/mcp_app_modules.ts:40-41` and `packages/cms/src/mcp_view/app_modules.tsx:174-175`. Saved apps and artifact pages are stored code that import `RecordForm` and `RecordDetail` by name. They are compiled at view time against this map, not built against the barrel. If the old names leave the runtime module map, every saved app that uses them stops rendering.

The fix is to rename the barrel exports, list `RowForm` and `RowDetail` in `MCP_APP_MODULES`, and keep `RecordForm` and `RecordDetail` as extra keys of the runtime module map through 1.x. That is a map entry for stored code, not a TypeScript alias, so it fits "no deprecated aliases". `show-app-guide.ts` and the MCP skill should teach the new names. The MCP view block's `type: "record"` (`packages/server/src/mcp/mcp-tools.ts:865,875`, `packages/cms/src/mcp_view/payload.ts:44`) is a wire value, and it stays.

## Collisions and their resolution

- **C1. `Entity` must not become `Row`.** In this codebase a row is the plain object: the SDK's `RowOf`/`TableRow`, the generated `Database[…]["Row"]`, and the hooks. `Entity<M>` is the admin's view model, `{ id, path, values, databaseId }`, and the code already converts between the two (`rowOfEntity`, `entityOfRow`). Three Entity types already have a row twin with another shape:
  - `EntityTableController` (`data: Entity[]`) beside `TableController` (`rows`, `ids`): `packages/cms-types/src/collections.ts:500,566`.
  - `EntitySelection` beside `RowSelection`: `collections.ts:181,271`.
  - `EntitySelectionController` beside `SelectionController`: `collections.ts:218` and `:108`.

  **Resolution:** give the view-model family an `Admin` prefix: `AdminRow`, `AdminTableController`, `AdminRowSelection`, `AdminSelectionController`, `adminSelectionControllerOf`, `rowOfAdminRow`, `adminRowOfRow`, `convertDataToAdminRow`, `AdminRowDataOptions`, `wrapAsAdminRowData`, `collectionAdminRowDataOptions`. Everything else says `Row`.

  A cheaper alternative also fits decision 1, which makes cms-types internal: stop exporting the view-model family from `@corabase/cms` and rename it only inside the packages. No app/, template or saas code imports `Entity`.
- **C2. `EntityForm` and `RecordForm` would both become `RowForm`.** `RecordForm` is the frozen, row-based primitive, so it gets `RowForm`. `EntityForm` (`packages/cms/src/form/EntityForm.tsx:60`, the form over the view model) becomes `AdminRowForm`, and `EntityFormProps` becomes `AdminRowFormProps`. Alternatively, drop both from the cms barrel: their only use outside the packages is 3 site lines.
- **C3. Two names are exported twice with different code.** `getEntityPreviewKeys` and `getEntityTitlePropertyKey` are each exported by both `@corabase/app` and `@corabase/cms`, with different implementations (the audit noted this). A straight rename carries the duplicate over. Keep one implementation and re-export it from the other package, in the same commit.
- **C4. `InferEntityType` must not become `InferRow`.** The schema already exports `InferRow` (`@corabase/server/schema`, `@corabase/types`), which infers from a table. `InferEntityType` infers from a `Properties` object. Proposed name: `InferPropertiesRow`.
- **C5. `entityActions` → `rowActions` collides with an existing prop.** `CollectionPanel` already has a `rowActions` prop that takes a render function, `(row, id) => ReactNode` (`packages/cms/src/components/CollectionPanel.tsx:101`). The `customizeTable` option is a list of actions or keys, and `CollectionPanel` also takes the same options through `collectionOverrides`. **Resolution:** rename CollectionPanel's prop to `renderRowActions` in the same commit. `CollectionPanel` is on the freeze list, so now is the time. The fallback is to name the option `rowActionItems`.
- Minor collisions:
  - `RowValues` is also a local, unexported component in `packages/studio/src/components/Branches/BranchDiffView.tsx:508`. Rename it locally.
  - `EntityRowActionsProps` becomes `RowActionsSlotProps`, matching the existing `RowActionsSlot` component, and not `RowActionsProps`, which reads like the props of `RowActionsRenderer` and `RowActionsContext`.

No proposed name equals an existing export in `exports.txt`, `server.api.txt` or cms-types (checked by script), and no two old names map to the same new one.

## Stored values and wire names touched

- **`openEntityMode`, `entityActions`, `defaultEntityAction`, `entityViews`, `hideFromEntityViews`, `includeEntityLink`.** These are also **keys of stored UI preferences**: `UiTablePreferences` and `UiFieldPreferences` in `packages/types/src/types/ui_preferences.ts:74-191`. The server validates them against `UI_PREFERENCE_TABLE_KEYS` and stores them in `cora.ui_preferences` and in the workspace and shipped UI config files (`packages/server/src/backend/create-backend.ts:2764-2793`). The collection editor also writes them into users' `frontend/src/cms/*.tsx` (`packages/cms/src/collection_editor/serializable_utils.ts:535-536`, `split_edit.ts:182-183`).

  Without aliases, three things are needed:
  1. The preference reader accepts the old keys and maps them to the new ones, either through 1.x or after a one-time rewrite of `cora.ui_preferences` JSON and the config files. A data migration is needed if the reader should drop them.
  2. The collection editor writes the new keys.
  3. `cora upgrade` rewrites users' `customizeTable` calls, because otherwise their files stop typechecking.
- **`RecordForm` and `RecordDetail`**: MCP app module names, as described above.
- **`EntityReference` and `EntityRelation`**: the admin's sessionStorage cache serializes them with `__type: "EntityReference"` / `"EntityRelation"` (`packages/app/src/util/entity_cache.ts:43,53,89,97`). Read both tags for a release, or keep the tag strings. The data is per tab and short-lived, so the risk is low.
- **Slot names** `entity.row.actions`, `entity.field.before` and `entity.field.after` (`packages/cms-types/src/types/slots.tsx:53-59`). They are not export names, but under decision 7 they are the public placement mechanism. Proposed names: `row.actions`, `field.before`, `field.after`. Slots are typed, so plugin code that uses an old key fails to compile, and the break is not silent. Docs: `website/src/content/docs/docs/frontend/slots.md:102-104`.
- **Untyped override keys** `"Entity.Form"`, `"Entity.SidePanel"` and `"Entity.MissingReference"`. These are strings in user code. Decision 7 retires untyped overrides, so they go with that work and are not renamed here. They are taught in `tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1022-1023`.
- **About 43 i18n keys** contain `entity` or `record`, for example `entity_saved`, `delete_entity_confirm_title` and `record_history`, in `CorabaseTranslations`. Users override translations by these keys. They are out of the export-name scope: keep them, or rename them later with a key map.
- **Docs URLs** `/docs/frontend/entity-actions/` and `/docs/frontend/entity-views/` are public. If the pages are renamed, add redirects.

## Kept: names that say Entity and are never renamed

| Name | Where | Why |
|---|---|---|
| `cora_entity_changes` (and legacy `rebase_entity_changes`) | NOTIFY channel, `contracts/surfaces/wire.txt` | Database/wire name; spec says never renamed |
| `packEntityChanges` | `@corabase/server-postgres` export | Names the `cora_entity_changes` payload it packs; it is the only Entity name outside app/cms. Keep, or rename only if the channel ever moves |
| `cora.entity_history` table, `entity_id` column | `packages/server-postgres/src/history/HistoryService.ts:180-279`, `packages/server/src/history/history-routes.ts:485` | Database names in every app database (contract 6) |
| socket frames | `wire.txt` | None contains Entity or Record. Frames like `FETCH_ONE`/`SAVE` stay |
| `derived-names.txt` | — | No Entity or Record lines |
| MCP view block `type: "record"` | `packages/server/src/mcp/mcp-tools.ts:865`, `packages/cms/src/mcp_view/payload.ts:44` | Wire value read by stored artifact pages |
| `corabase-entity-history` skill name, legacy `rebase-entity-history` | `packages/cli/src/commands/skills.ts:486`, skills dir | A file name installed in users' agent dirs. Renaming means adding it to the CLI's removal list, which is out of scope here |
| `entity_cache::` sessionStorage prefix | `packages/app/src/util/entity_cache.ts:5` | Not an export. Renaming it would only drop one tab's unsaved local backup |

## Follow-on, same family, outside the 119

Members of exported types also say entity. There are about 64 distinct member names, most of them the i18n keys above. The ones that are code are `entity` (7 types), `entities`, `entityId` (7), `parentEntityIds` (10), `selectedEntityId`, `highlightedEntities`, `onEntityClick`, `setEntities`, `getEntity`, `entityRepository`, `entitiesDisplayedFirst`, `collectionEntitiesCount`, `showRecordMeta` and `EntityFormActionsComponent`. Examples: `FormRailProps.entity`, `DetailViewBindingProps.entityId`, `SaveCollectionParams.parentEntityIds`. Renaming those is a prop rename on frozen components. Decide whether 1.0 includes them: the same map rule applies, `entity` → `adminRow` (C1: a `row` is the plain object) and `entityId` → `rowId`. Done for the props an app writes or is handed, with the old names kept as deprecated aliases until 2.0: `parentRowIds`, `selectedRowId`, `highlightedRows`, `rowsDisplayedFirst`, `rowCount`, `RowFormActionsComponent`, and `onRowClick(row, id)` for `onEntityClick(entity)`.

## Map

Column notes:

- Counts are lines that match the old name as a whole word (`git grep -w`).
- **docs (EN)** is `docs/` without `audits/` and `plans/`, plus `website/src/content/docs/docs/` without `CHANGELOG.md` and `upgrading/`.
- **locale files** is the number of de/es/fr/it/pt doc files that name it. They follow the English docs.
- **skills** is `tooling/corabase-agent-skills/`.
- **site** is the website code outside the docs and blog.
- **saas** is the fresh clone without its `docs/` and drizzle files.
- **Packages whose src uses it** shows whether a rename crosses packages. For `Entity` that column is inflated by prose.
- There is no alias column: per Francesco, there are no aliases.

### 1. `contracts/surfaces/exports.txt`, names that say `Entity` (the 63)

| Old | New | Package | Kind | app | templates | docs (EN) | locale files | skills | site | saas | Packages whose src uses it | Note |
|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|---|---|
| `EntityDisplayCache` | `RowDisplayCache` | @corabase/app | class | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `clearEntityDrafts` | `clearRowDrafts` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app |  |
| `clearEntityMemoryCache` | `clearRowMemoryCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app |  |
| `deleteEntityWithCallbacks` | `deleteRowWithCallbacks` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `getAdminEntityChildViews` | `getAdminRowChildViews` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `getEntityFromCache` | `getRowFromCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `getEntityFromMemoryCache` | `getRowFromMemoryCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `getEntityImagePreviewPropertyKey` | `getRowImagePreviewPropertyKey` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `getEntityPreviewKeys` | `getRowPreviewKeys` | @corabase/app + @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms | Collision: see C3. |
| `getEntityTitlePropertyKey` | `getRowTitlePropertyKey` | @corabase/app + @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms | Collision: see C3. |
| `getSharedEntityDisplayCache` | `getSharedRowDisplayCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `removeEntityFromCache` | `removeRowFromCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `removeEntityFromMemoryCache` | `removeRowFromMemoryCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `rowOfEntity` | `rowOfAdminRow` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `saveEntityToCache` | `saveRowToCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `saveEntityToMemoryCache` | `saveRowToMemoryCache` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `saveEntityWithCallbacks` | `saveRowWithCallbacks` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `NavigationViewEntityCustomInternal` | `NavigationViewRowCustomInternal` | @corabase/app | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `NavigationViewEntityInternal` | `NavigationViewRowInternal` | @corabase/app | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app |  |
| `EntityDisplayKey` | `RowDisplayKey` | @corabase/app | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app |  |
| `SaveEntityWithCallbacksProps` | `SaveRowWithCallbacksProps` | @corabase/app | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `copyEntityAction` | `copyRowAction` | @corabase/cms | const | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `deleteEntityAction` | `deleteRowAction` | @corabase/cms | const | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `editEntityAction` | `editRowAction` | @corabase/cms | const | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `unlinkEntityAction` | `unlinkRowAction` | @corabase/cms | const | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `EntityTableCell` | `RowTableCell` | @corabase/cms | const | 0 | 0 | 0 | 0 | 0 | 1 | 0 | cms |  |
| `convertDataToEntity` | `convertDataToAdminRow` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityCardBinding` | `RowCardBinding` | @corabase/cms | function | 0 | 0 | 1 | 0 | 3 | 0 | 0 | cms |  |
| `EntityForm` | `AdminRowForm` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 3 | 0 | app,cms,forms | Collision: see C2. |
| `EntityFormBinding` | `RowFormBinding` | @corabase/cms | function | 0 | 0 | 1 | 0 | 1 | 0 | 0 | cms |  |
| `EntityFormPanel` | `RowFormPanel` | @corabase/cms | function | 0 | 0 | 1 | 5 | 0 | 0 | 0 |  |  |
| `EntityPreviewBinding` | `RowPreviewBinding` | @corabase/cms | function | 0 | 0 | 1 | 0 | 3 | 0 | 0 | cms |  |
| `EntityViewBinding` | `RowViewBinding` | @corabase/cms | function | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `getEntityCSVExportableData` | `getRowCSVExportableData` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `getEntityJsonExportableData` | `getRowJsonExportableData` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `getEntityTitlePropertyKeyForEntity` | `getRowTitlePropertyKeyForRow` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `getEntityViewWidth` | `getRowViewWidth` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `getInitialEntityValues` | `getInitialRowValues` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `hasEntityId` | `hasRowId` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms |  |
| `InlineEntityListPreview` | `InlineRowListPreview` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `mergeEntityActions` | `mergeRowActions` | @corabase/cms | function | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms |  |
| `NestedEntityPreviewBoundary` | `NestedRowPreviewBoundary` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `resolveEntityAction` | `resolveRowAction` | @corabase/cms | function | 0 | 0 | 0 | 0 | 1 | 0 | 0 | cms,cms-types |  |
| `resolveEntityActionState` | `resolveRowActionState` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `resolveEntityView` | `resolveRowView` | @corabase/cms | function | 0 | 0 | 0 | 0 | 1 | 0 | 0 | app,cms |  |
| `useEntitySlots` | `useRowSlots` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `useEntityTitle` | `useRowTitle` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityAction` | `RowAction` | @corabase/cms (re-export of cms-types) | interface | 0 | 0 | 0 | 0 | 2 | 0 | 0 | app,cli,cms,cms-types |  |
| `EntityActionState` | `RowActionState` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityFormActionsProps` | `RowFormActionsProps` | @corabase/cms | interface | 0 | 0 | 1 | 5 | 0 | 0 | 0 | cms |  |
| `EntityPreviewSlots` | `RowPreviewSlots` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityTableCellOpener` | `RowTableCellOpener` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityTableCellProps` | `RowTableCellProps` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityViewBindingProps` | `RowViewBindingProps` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `ResolvedNavigationEntity` | `ResolvedNavigationRow` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `UseEntityDisplayParams` | `UseRowDisplayParams` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `UseEntityHistoryResult` | `UseRowHistoryResult` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `EntityFormBindingProps` | `RowFormBindingProps` | @corabase/cms | type | 0 | 0 | 1 | 5 | 0 | 0 | 0 | cms |  |
| `EntityFormPanelProps` | `RowFormPanelProps` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |  |
| `EntityFormPanelSavedParams` | `RowFormPanelSavedParams` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 |  |  |
| `EntityFormProps` | `AdminRowFormProps` | @corabase/cms | type | 0 | 0 | 1 | 5 | 0 | 0 | 0 | app,cms | Collision: see C2. |
| `EntityPreviewLayout` | `RowPreviewLayout` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `InlineEntityListPreviewProps` | `InlineRowListPreviewProps` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |

### 2. `contracts/surfaces/exports.txt`, names that say `entity`/`Entities` and that the 63 missed (8)

| Old | New | Package | Kind | app | templates | docs (EN) | locale files | skills | site | saas | Packages whose src uses it | Note |
|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|---|---|
| `entityDisplayKey` | `rowDisplayKey` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `entityOfRow` | `adminRowOfRow` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms |  |
| `entitySelectionControllerOf` | `adminSelectionControllerOf` | @corabase/app | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms | Collision: see C1. |
| `downloadEntitiesExport` | `downloadRowsExport` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `entityActionName` | `rowActionName` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `fetchAllEntitiesForExport` | `fetchAllRowsForExport` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `saveImportedEntities` | `saveImportedRows` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `DownloadEntitiesExportParams` | `DownloadRowsExportParams` | @corabase/cms | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |

### 3. `contracts/surfaces/exports.txt`, names that say `Record` (the 9)

| Old | New | Package | Kind | app | templates | docs (EN) | locale files | skills | site | saas | Packages whose src uses it | Note |
|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|---|---|
| `RecordDetail` | `RowDetail` | @corabase/cms | function | 0 | 0 | 8 | 20 | 6 | 5 | 0 | app,cms,server,types | **Stored code:** a name in the MCP app module contract (`mcp_app_modules.ts:41`). |
| `RecordForm` | `RowForm` | @corabase/cms | function | 0 | 0 | 16 | 30 | 10 | 9 | 0 | app,cms,server,types,ui | **Stored code:** a name in the MCP app module contract (`packages/types/src/types/mcp_app_modules.ts:40`). Saved apps import it. |
| `RecordMeta` | `RowMeta` | @corabase/cms | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `updateRecord` | `updateRow` | @corabase/cms | function | 23 | 0 | 10 | 10 | 2 | 0 | 0 | cms |  |
| `RecordDetailOptions` | `RowDetailOptions` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `RecordDetailProps` | `RowDetailProps` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `RecordFormOptions` | `RowFormOptions` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `RecordFormProps` | `RowFormProps` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |
| `RecordPanelCollection` | `RowPanelCollection` | @corabase/cms | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms |  |

### 4. `@corabase/cms-types` names that `exports.txt` does not cover (33, plus `EntityAction`, already in section 1)

| Old | New | Package | Kind | app | templates | docs (EN) | locale files | skills | site | saas | Packages whose src uses it | Note |
|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|---|---|
| `Entity` | `AdminRow` | @corabase/cms-types | interface | 0 | 0 | 0 code (76 prose lines) | prose only | 6 | 5 | 0 | app,cli,client,cms,cms-types,common,firebase,server,server-postgres,studio,types,ui | Collision: see C1. Docs lines are prose ("Entity History" page titles and the like). The skills lines are `corabase-sdk/SKILL.md:161-277`, which say the SDK returns `Entity[]`; that is wrong today: it returns rows. The site lines are a local type in `website/src/components/demos/EntityViewDemo.tsx`. |
| `EntityValues` | `RowValues` | @corabase/cms-types | type | 0 | 0 | 1 | 5 | 0 | 0 | 0 | app,cli,cms,cms-types,plugin-ai |  |
| `EntitySelection` | `AdminRowSelection` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms,cms-types | Collision: see C1. |
| `EntitySelectionController` | `AdminSelectionController` | @corabase/cms-types | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms,cms-types | Collision: see C1. |
| `EntityTableController` | `AdminTableController` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms,cms-types | Collision: see C1. |
| `TableEntityView` | `TableRowView` | @corabase/cms-types | type | 0 | 0 | 1 | 5 | 0 | 0 | 0 | cli,cms-types |  |
| `TableEntityActionProps` | `TableRowActionProps` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms-types |  |
| `TableEntityAction` | `TableRowAction` | @corabase/cms-types | interface | 0 | 0 | 4 | 10 | 0 | 0 | 0 | cli,cms-types |  |
| `EntityChildView` | `RowChildView` | @corabase/cms-types | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms-types |  |
| `InferEntityType` | `InferPropertiesRow` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms-types,firebase | See C4. |
| `EntityActionClickProps` | `RowActionClickProps` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms,cms-types |  |
| `EntityLinkBuilder` | `RowLinkBuilder` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms-types |  |
| `EntityDisplayResolverParams` | `RowDisplayResolverParams` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms-types |  |
| `EntityDisplayResolver` | `RowDisplayResolver` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms-types |  |
| `EntityDisplaySource` | `RowDisplaySource` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms-types |  |
| `EntityDisplay` | `RowDisplay` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms,cms-types |  |
| `ENTITY_DISPLAY_ROLES` | `ROW_DISPLAY_ROLES` | @corabase/cms-types | const | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cms,cms-types |  |
| `EntityDisplayRole` | `RowDisplayRole` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms,cms-types |  |
| `EntityReferenceProps` | `RowReferenceProps` | @corabase/cms-types | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms-types |  |
| `EntityReference` | `RowReference` | @corabase/cms-types | class | 0 | 0 | 2 | 5 | 1 | 0 | 0 | app,cli,cms,cms-types,firebase,forms,plugin-review,utils | **Stored:** `__type: "EntityReference"` tag in sessionStorage (`packages/app/src/util/entity_cache.ts:43,89`). |
| `EntityRelation` | `RowRelation` | @corabase/cms-types | class | 0 | 0 | 3 | 15 | 0 | 0 | 0 | app,cli,cms,cms-types,plugin-review,server-postgres | **Stored:** `__type: "EntityRelation"` tag in sessionStorage (`entity_cache.ts:53,97`). |
| `EntityCustomView` | `RowCustomView` | @corabase/cms-types | type | 0 | 0 | 0 | 0 | 1 | 0 | 0 | app,cli,cms,cms-types |  |
| `EntityCustomViewParams` | `RowCustomViewParams` | @corabase/cms-types | interface | 2 | 3 | 11 | 20 | 4 | 0 | 0 | cli,cms,cms-types |  |
| `EntityRowActionsProps` | `RowActionsSlotProps` | @corabase/cms-types | interface | 0 | 0 | 1 | 5 | 0 | 0 | 0 | cms-types |  |
| `EntityFieldSlotProps` | `RowFieldSlotProps` | @corabase/cms-types | interface | 0 | 0 | 2 | 5 | 0 | 0 | 0 | cms-types |  |
| `getEntityChildViews` | `getRowChildViews` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms,cms-types |  |
| `normalizeToEntityRelation` | `normalizeToRowRelation` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | cli,cms,cms-types |  |
| `canEditEntity` | `canEditRow` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms-types |  |
| `canCreateEntity` | `canCreateRow` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms-types |  |
| `canDeleteEntity` | `canDeleteRow` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms-types |  |
| `collectionEntityDataOptions` | `collectionAdminRowDataOptions` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cms-types,common |  |
| `EntityDataOptions` | `AdminRowDataOptions` | @corabase/cms-types | interface | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms-types |  |
| `wrapAsEntityData` | `wrapAsAdminRowData` | @corabase/cms-types | function | 0 | 0 | 0 | 0 | 0 | 0 | 0 | app,cli,cms-types |  |

### 5. `customizeTable` options and their siblings

| Old | New | Package | Kind | app | templates | docs (EN) | locale files | skills | site | saas | Packages whose src uses it | Note |
|---|---|---|---|--:|--:|--:|--:|--:|--:|--:|---|---|
| `openEntityMode` | `openRowMode` | @corabase/cms-types (customizeTable option; also UiTablePreferences in @corabase/types) | option key | 1 | 1 | 2 | 5 | 5 | 0 | 2 | cli,cms,cms-types,common,types | **Stored:** a key of `UiTablePreferences` (`packages/types/src/types/ui_preferences.ts:150,180`), held in `cora.ui_preferences` and UI config files. The collection editor writes it (`packages/cms/src/collection_editor/serializable_utils.ts:535`, `split_edit.ts:182`). |
| `entityActions` | `rowActions` | @corabase/cms-types (customizeTable option; CorabaseCMS prop; UiTablePreferences) | option key | 8 | 0 | 16 | 35 | 9 | 0 | 0 | app,cli,cms,cms-types,common,types | **Stored:** a `UiTablePreferences` key (`ui_preferences.ts:160,177`). Also a `<CorabaseCMS entityActions>` prop. Collision: see C5. |
| `defaultEntityAction` | `defaultRowAction` | @corabase/cms-types (customizeTable option; UiTablePreferences) | option key | 2 | 0 | 1 | 5 | 0 | 0 | 0 | cli,cms,cms-types,common,types | **Stored:** a `UiTablePreferences` key (`ui_preferences.ts:151,176`), written by the collection editor (`serializable_utils.ts:536`). |
| `entityViews` | `rowViews` | @corabase/cms-types (customizeTable option; CorabaseCMS prop; UiTablePreferences) | option key | 3 | 2 | 12 | 30 | 11 | 0 | 0 | app,cli,cms,cms-types,common,types | **Stored:** a `UiTablePreferences` key (`ui_preferences.ts:163,177`). Also a `<CorabaseCMS entityViews>` prop. |
| `hideFromEntityViews` | `hideFromRowViews` | @corabase/cms-types (customizeTable option; UiTablePreferences) | option key | 1 | 0 | 3 | 10 | 0 | 0 | 0 | app,cli,cms,cms-types,common,types | **Stored:** a `UiTablePreferences` key (`ui_preferences.ts:132,178`). |
| `includeEntityLink` | `includeRowLink` | @corabase/types (field ui option; UiFieldPreferences) | option key | 0 | 0 | 3 | 10 | 0 | 0 | 0 | cli,cms,cms-types,common,types | **Stored:** a `UiFieldPreferences` key (`ui_preferences.ts:74,191`). |

## Call sites to change in the same commit

One block per rename that has uses outside `packages/`: `[app]`, `[tpl]` templates, `[doc]` English docs, `[skl]` skills, `[site]` website code, `[saas]`. The locale copies are counted, not listed. Renames with no block have no use outside `packages/`, so only their package sources change. In the saas `openEntityMode` block, `test/plan-corpus-legacy/` is a frozen fixture of old collections (history): leave it. The real saas call site is `frontend/src/cms/users.tsx:18`.

### copyEntityAction -> copyRowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1068:    copyEntityAction,

### deleteEntityAction -> deleteRowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1069:    deleteEntityAction,

### editEntityAction -> editRowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1067:    editEntityAction,

### unlinkEntityAction -> unlinkRowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1070:    unlinkEntityAction, // 0.26+: removes a row from a junction-backed tab, deleting nothing

### EntityTableCell -> RowTableCell
[site] website/src/components/demos/EntityViewDemo.tsx:348:/* ─── Entity Row ─── (VirtualTableRow + EntityTableCell)

### EntityCardBinding -> RowCardBinding
[doc] docs/design/instatic-distilled.html:1202:          <tr><td>Hover</td><td class="mono">primary/5 tint; black/10 darkening</td><td class="change">White 6% everywhere. Hover always goes lighter and never changes hue.<
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1008:| `EntityCardBinding` | Card representation of an entity |
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:198:| `Collection.Card` | `EntityCardBinding` | `packages/cms/src/components/CollectionViewBinding/EntityCardBinding.tsx` |
[skl] tooling/corabase-agent-skills/skills/corabase-design-language/SKILL.md:817:> **IMPORTANT FOR AGENTS:** The internal `EntityCardBinding` component (used for card-view in collection grids) uses `hover:-translate-y-0.

### EntityForm -> AdminRowForm
[site] website/src/components/CollectionLayersSection.astro:175:                    {/* Entity form — the real EntityForm's fields */}
[site] website/src/components/CollectionPowerSection.astro:250:            {/* Entity Form — matches real EntityForm styling */}
[site] website/src/components/demos/OrdersListDemo.tsx:306:     EntityForm / FieldBlock  the 52px top bar on the SHEET, the folder tab

### EntityFormBinding -> RowFormBinding
[doc] docs/bug-classes.md:1756:| the controller-mediated navigations, on a second pass | **the first pass had missed them** — grepping `navigate(` over `packages/cms/src` finds seventeen files and none of the calls tha
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:205:| `Entity.Form` | `EntityFormBinding` | `packages/cms/src/form/EntityFormBinding.tsx` |

### EntityFormPanel -> RowFormPanel
[doc] website/src/content/docs/docs/frontend/panels.md:134:`<RecordForm>` does the same for one record's form (it was `EntityFormPanel`
[locales] 5 files

### EntityPreviewBinding -> RowPreviewBinding
[doc] docs/admin-import-cycles.md:42:second loop by rendering `EntityPreviewBinding`, which renders previews.
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1007:| `EntityPreviewBinding` | Reference/relation preview chip |
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1026:> ships is `EntityPreviewBinding`. Importing a slot name gets you `undefined`.
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:208:| `EntityPreview` | `EntityPreviewBinding` | `packages/cms/src/components/EntityPreviewBinding.tsx` |

### EntityViewBinding -> RowViewBinding
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1005:| `EntityViewBinding` | Entity detail/edit view |

### mergeEntityActions -> mergeRowActions
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1056:| `mergeEntityActions(...)` | Merge entity action arrays |

### resolveEntityAction -> resolveRowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1057:| `resolveEntityAction(...)` | Resolve an entity action |

### resolveEntityView -> resolveRowView
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1058:| `resolveEntityView(...)` | Resolve an entity view |

### EntityAction -> RowAction
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1075:These are pre-built `EntityAction` objects that can be added to a collection's `entityActions` array.
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:305:    entityActions?: EntityAction[];

### EntityFormActionsProps -> RowFormActionsProps
[doc] website/src/content/docs/docs/frontend/component-overrides.md:171:`EntityFormBindingProps`, `EntityFormActionsProps`, `CollectionTableBindingProps`,
[locales] 5 files

### EntityFormBindingProps -> RowFormBindingProps
[doc] website/src/content/docs/docs/frontend/component-overrides.md:171:`EntityFormBindingProps`, `EntityFormActionsProps`, `CollectionTableBindingProps`,
[locales] 5 files

### EntityFormProps -> AdminRowFormProps
[doc] website/src/content/docs/docs/frontend/component-overrides.md:170:and `FilterFieldBindingProps` (`@corabase/cms-types`); `EntityFormProps`,
[locales] 5 files

### RecordDetail -> RowDetail
[doc] website/src/content/docs/docs/ai/remote-mcp.md:145:      `RecordDetail`, `FieldValue` and `useSidePanel`, each naming its
[doc] website/src/content/docs/docs/frontend/additional-columns.md:14:or in the `fields` a `RecordForm` or `RecordDetail` is given.
[doc] website/src/content/docs/docs/frontend/index.md:200:`<RecordForm>`, `<RecordDetail>` and `<FieldValue>` work anywhere under
[doc] website/src/content/docs/docs/frontend/panels.md:4:description: "Show one table, one record's form, one record or one value in a page of your own: CollectionPanel, RecordForm, RecordDetail, FieldValue and Collectio
[doc] website/src/content/docs/docs/frontend/panels.md:150:Like `CollectionPanel`, the form and `RecordDetail` take a table by its slug
[doc] website/src/content/docs/docs/frontend/panels.md:196:`<RecordDetail>` is the read-only twin of `RecordForm`. It loads the
[doc] website/src/content/docs/docs/frontend/panels.md:205:import { RecordDetail } from "@corabase/cms";
[doc] website/src/content/docs/docs/frontend/panels.md:207:<RecordDetail
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:25:| One record, read-only, in your own page | `<RecordDetail>` | `@corabase/cms` |
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:456:- `RecordDetail` (0.29+) is the read-only twin: `collection`, `id`,
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:999:| `RecordDetail` | One record, read-only, in a page of your own app; `fields`, `collectionOverrides` (0.29+) |
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:16:   `FormField`, `RecordDetail`, `FieldValue`, `CollectionsProvider`,
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:126:- **A record to read, not edit, is `RecordDetail`** (0.29+), with the same
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:162:  `RecordDetail` as `detail`. It lays out by its container's width, so it
[site] website/public/llms.txt:142:- [Panels in a page of your own](https://corabase.dev/docs/frontend/panels.md): Show one table, one record's form, one record or one value in a page of your own: CollectionPanel, Record
[site] website/src/i18n/de.ts:61:    "<code>CollectionPanel</code> nimmt <code>where</code>, <code>fields</code> und deine eigenen Buttons in jeder Zeile. <code>RecordForm</code> nimmt dein eigenes Layout aus <code>FormF
[site] website/src/i18n/en.ts:83:    "<code>CollectionPanel</code> takes <code>where</code>, <code>fields</code> and your own buttons on every row. <code>RecordForm</code> takes your own layout of <code>FormField</code>s
[site] website/src/i18n/es.ts:62:    "<code>CollectionPanel</code> acepta <code>where</code>, <code>fields</code> y tus propios botones en cada fila. <code>RecordForm</code> acepta tu propia disposición de <code>FormFie
[site] website/src/i18n/fr.ts:62:    "<code>CollectionPanel</code> prend <code>where</code>, <code>fields</code> et vos propres boutons sur chaque ligne. <code>RecordForm</code> prend votre propre disposition de <code>Fo
[locales] 20 files

### RecordForm -> RowForm
[doc] docs/hosted-mcp-connector.md:339:  panel's own components (`<Corabase>`, `CollectionPanel`, `RecordForm`)
[doc] website/src/content/docs/docs/ai/remote-mcp.md:144:      app the clicked row as `useRows` reads it), `RecordForm` and `FormField`,
[doc] website/src/content/docs/docs/frontend/additional-columns.md:14:or in the `fields` a `RecordForm` or `RecordDetail` is given.
[doc] website/src/content/docs/docs/frontend/customizing.md:39:always opens the same row. `RecordForm` given an id edits that record, and
[doc] website/src/content/docs/docs/frontend/customizing.md:59:import { customizeTable, RecordForm } from "@corabase/cms";
[doc] website/src/content/docs/docs/frontend/customizing.md:79:            <RecordForm collection={"site_settings"} id={"site"}/>
[doc] website/src/content/docs/docs/frontend/form-layout.md:133:fields yourself with `<RecordForm>` and `<FormField>` in a page of your own
[doc] website/src/content/docs/docs/frontend/index.md:200:`<RecordForm>`, `<RecordDetail>` and `<FieldValue>` work anywhere under
[doc] website/src/content/docs/docs/frontend/panels.md:4:description: "Show one table, one record's form, one record or one value in a page of your own: CollectionPanel, RecordForm, RecordDetail, FieldValue and Collectio
[doc] website/src/content/docs/docs/frontend/panels.md:134:`<RecordForm>` does the same for one record's form (it was `EntityFormPanel`
[doc] website/src/content/docs/docs/frontend/panels.md:143:<RecordForm
[doc] website/src/content/docs/docs/frontend/panels.md:169:import { RecordForm, FormField } from "@corabase/cms";
[doc] website/src/content/docs/docs/frontend/panels.md:171:<RecordForm collection="orders" id={orderId}>
[doc] website/src/content/docs/docs/frontend/panels.md:177:</RecordForm>
[doc] website/src/content/docs/docs/frontend/panels.md:183:`<RecordForm collection="orders" id={orderId} fields={["status", "notes"]} compact/>`.
[doc] website/src/content/docs/docs/frontend/panels.md:196:`<RecordDetail>` is the read-only twin of `RecordForm`. It loads the
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:24:| One record's form in your own page | `<RecordForm>` | `@corabase/cms` |
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:430:import { CollectionPanel, RecordForm } from "@corabase/cms";
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:439:        <RecordForm collection={postsCollection} id="123"
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:446:- `RecordForm` props (0.29+): `fields?: string[]` shows only those fields,
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:997:| `RecordForm` | One record's form in a page of your own app (0.25+); `fields`, `FormField` children, `compact`, `collectionOverrides` (0.29+) |
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:15:1. **Building blocks** you render: `CollectionPanel`, `RecordForm`,
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:112:- **A singleton is a normal table + a page with `RecordForm` at a
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:116:- **A form showing some fields, or laid out your way, is `RecordForm`
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:119:  `<RecordForm collection="orders" id={id}><div>…<FormField name="status"/>…</div></RecordForm>`
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:161:  (`onRowClick`, `highlightedIds`) as `master` and an `RecordForm` or
[site] website/public/llms.txt:142:- [Panels in a page of your own](https://corabase.dev/docs/frontend/panels.md): Show one table, one record's form, one record or one value in a page of your own: CollectionPanel, Record
[site] website/src/components/ReleasePartsSection.astro:23: * sources, where the table and form are CollectionPanel and RecordForm over a
[site] website/src/components/ReleasePartsSection.astro:40:import { CollectionPanel, RecordForm } from "@corabase/cms";
[site] website/src/components/ReleasePartsSection.astro:105:            <RecordForm key={openId} collection="orders" id={openId}
[site] website/src/components/demos/OrderDeskPreview.tsx:18:   `CollectionPanel` and `RecordForm` reading through `<Corabase>`; with no
[site] website/src/i18n/de.ts:61:    "<code>CollectionPanel</code> nimmt <code>where</code>, <code>fields</code> und deine eigenen Buttons in jeder Zeile. <code>RecordForm</code> nimmt dein eigenes Layout aus <code>FormF
[site] website/src/i18n/en.ts:83:    "<code>CollectionPanel</code> takes <code>where</code>, <code>fields</code> and your own buttons on every row. <code>RecordForm</code> takes your own layout of <code>FormField</code>s
[site] website/src/i18n/es.ts:62:    "<code>CollectionPanel</code> acepta <code>where</code>, <code>fields</code> y tus propios botones en cada fila. <code>RecordForm</code> acepta tu propia disposición de <code>FormFie
[site] website/src/i18n/fr.ts:62:    "<code>CollectionPanel</code> prend <code>where</code>, <code>fields</code> et vos propres boutons sur chaque ligne. <code>RecordForm</code> prend votre propre disposition de <code>Fo
[locales] 30 files

### updateRecord -> updateRow
[app] app/frontend/src/cms/exercises.tsx:1:import { customizeTable, updateRecord } from "@corabase/cms";
[app] app/frontend/src/cms/exercises.tsx:18:                updateRecord(context, collection?.slug ?? path, id, { status: "published" }, "Exercise published")
[app] app/frontend/src/cms/exercises.tsx:29:                updateRecord(context, collection?.slug ?? path, id, { is_featured: true }, "Exercise featured")
[app] app/frontend/src/cms/exercises.tsx:38:                updateRecord(context, collection?.slug ?? path, id, { status: "archived", is_featured: false }, "Exercise archived")
[app] app/frontend/src/cms/lib/actions.ts:13: * Writing a record is `updateRecord` from `@corabase/cms`; what is here is
[app] app/frontend/src/cms/orders.tsx:1:import { customizeTable, updateRecord } from "@corabase/cms";
[app] app/frontend/src/cms/orders.tsx:24:                updateRecord(context, collection?.slug ?? path, id, {
[app] app/frontend/src/cms/orders.tsx:41:                updateRecord(context, collection?.slug ?? path, id,
[app] app/frontend/src/cms/orders.tsx:62:                updateRecord(context, collection?.slug ?? path, id,
[app] app/frontend/src/cms/posts.tsx:1:import { customizeTable, updateRecord } from "@corabase/cms";
[app] app/frontend/src/cms/posts.tsx:19:                updateRecord(context, collection?.slug ?? path, id,
[app] app/frontend/src/cms/posts.tsx:31:                updateRecord(context, collection?.slug ?? path, id, { status: "needs_review" }, "Sent for review")
[app] app/frontend/src/cms/posts.tsx:40:                updateRecord(context, collection?.slug ?? path, id, { status: "draft" }, "Post moved back to drafts")
[app] app/frontend/src/cms/products.tsx:1:import { customizeTable, updateRecord } from "@corabase/cms";
[app] app/frontend/src/cms/products.tsx:18:                updateRecord(context, collection?.slug ?? path, id, { status: "active" }, "Product published")
[app] app/frontend/src/cms/products.tsx:28:                updateRecord(context, collection?.slug ?? path, id,
[app] app/frontend/src/cms/products.tsx:41:                updateRecord(context, collection?.slug ?? path, id, { is_featured: true }, "Featured on the homepage")
[app] app/frontend/src/cms/products.tsx:50:                updateRecord(context, collection?.slug ?? path, id, { status: "archived", is_featured: false }, "Product archived")
[app] app/frontend/src/cms/tickets.tsx:1:import { customizeTable, updateRecord } from "@corabase/cms";
[app] app/frontend/src/cms/tickets.tsx:21:                updateRecord(context, collection?.slug ?? path, id, {
[app] app/frontend/src/cms/tickets.tsx:34:                updateRecord(context, collection?.slug ?? path, id, { status: "resolved" }, "Ticket resolved")
[app] app/frontend/src/cms/tickets.tsx:49:                return updateRecord(context, collection?.slug ?? path, id, { priority: next }, `Priority raised to ${next}`);
[app] app/frontend/src/cms/tickets.tsx:59:                updateRecord(context, collection?.slug ?? path, id, { status: "open" }, "Ticket reopened")
[doc] website/src/content/docs/docs/frontend/customize-table.md:15:import { customizeTable, updateRecord } from "@corabase/cms";
[doc] website/src/content/docs/docs/frontend/customize-table.md:58:                updateRecord(context, "posts", id, { status: "published", publishDate: new Date().toISOString() }, "Published"),
[doc] website/src/content/docs/docs/frontend/customize-table.md:485:- [Entity actions](/docs/frontend/entity-actions/): `entityActions` and `updateRecord`
[doc] website/src/content/docs/docs/frontend/entity-actions.md:11:`updateRecord` covers the write most of them make.
[doc] website/src/content/docs/docs/frontend/entity-actions.md:18:import { customizeTable, updateRecord, resolveSelection } from "@corabase/cms";
[doc] website/src/content/docs/docs/frontend/entity-actions.md:31:        for (const id of ids) await updateRecord(context, "products", id, { status: "active" });
[doc] website/src/content/docs/docs/frontend/entity-actions.md:47:                updateRecord<typeof products>(context, "products", id,
[doc] website/src/content/docs/docs/frontend/entity-actions.md:72:## `updateRecord`
[doc] website/src/content/docs/docs/frontend/entity-actions.md:74:`updateRecord(context, slug, id, patch, message?)` writes `patch` onto one
[doc] website/src/content/docs/docs/frontend/entity-actions.md:83:- `updateRecord<typeof products>(…)` checks `patch` against what an update of
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:849:import { customizeTable, updateRecord } from "@corabase/cms";
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:875:                updateRecord(context, "posts", id, { status: "published", publish_date: new Date().toISOString() }, "Post published")
[locales] 10 files

### Entity -> AdminRow (code uses only; the docs' 76 other lines are prose like "Entity History", reviewed separately)
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:161:| `find` | `find(params?)` | `{ data: Entity[], meta }` | List documents with filtering/pagination |
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:167:| `createMany` | `createMany(rows, { upsert? })` | `Entity[]` | Insert many rows in one transaction |
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:168:| `updateMany` | `updateMany([{ id, data }])` | `Entity[]` | Update many rows in one transaction |
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:170:| `findAll` | `findAll(params?)` | `Entity[]` | Every matching row, paging internally |
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:171:| `iterate` | `iterate(params?)` | `AsyncIterable<Entity>` | Stream matching rows page by page |
tooling/corabase-agent-skills/skills/corabase-sdk/SKILL.md:277:// response.data  → Entity[]
website/src/components/demos/EntityViewDemo.tsx:17:const MOCK_ENTITIES: Entity[] = [
website/src/components/demos/EntityViewDemo.tsx:363:  entity: Entity;
website/src/components/demos/EntityViewDemo.tsx:515:  const [tableOverrides, setTableOverrides] = useState<Record<string, Partial<Entity>>>({});
website/src/components/demos/EntityViewDemo.tsx:929:...tableOverrides[entity.id] } as Entity;
website/src/components/demos/EntityViewDemo.tsx:950:                  const merged = { ...entity, ...tableOverrides[entity.id] } as Entity;
website/src/content/docs/docs/backend/history.md:2:title: Entity History
website/src/content/docs/docs/backend/history.md:3:sidebar_label: Entity History
website/src/content/docs/docs/frontend/entity-actions.md:2:title: Entity Actions
website/src/content/docs/docs/frontend/entity-actions.md:3:sidebar_label: Entity Actions
website/src/content/docs/docs/frontend/entity-views.md:2:title: Entity Views
website/src/content/docs/docs/frontend/entity-views.md:3:sidebar_label: Entity Views
[saas] frontend/src: none (one hit is in docs/imported-from-oss, history)

### EntityValues -> RowValues
[doc] website/src/content/docs/docs/frontend/entity-views.md:67:| `modifiedValues` | `EntityValues` | Current form values, unsaved edits included (live as user types), typed for the editor: a date is a `Date` |
[locales] 5 files

### TableEntityView -> TableRowView
[doc] website/src/content/docs/docs/frontend/customize-table.md:270:| `entityViews` | `(string \| TableEntityView)[]` | Extra tabs on a record. See [Entity views](/docs/frontend/entity-views/). |
[locales] 5 files

### TableEntityAction -> TableRowAction
[doc] website/src/content/docs/docs/frontend/customize-table.md:267:| `entityActions` | `(string \| TableEntityAction)[]` | Actions on a record. An object, or the key of one registered on `<CorabaseCMS entityActions>`. S
[doc] website/src/content/docs/docs/frontend/customize-table.md:269:| `resetPasswordAction` | `false \| TableEntityAction` | The auth table only (`defineAuthTable`): `false` removes the built-in reset-password action, an
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:302:import type { TableEntityAction } from "@corabase/cms-types";
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:304:export const draftChanges: TableEntityAction = {
[locales] 10 files

### EntityReference -> RowReference
[doc] docs/bug-classes.md:925:protect `EntityReference` and `GeoPoint`, is what converted a contained write
[doc] website/src/content/docs/docs/frontend/index.md:185:relation as an `EntityRelation` (the value classes `EntityRelation`, `EntityReference`,
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:271:    getParentReferencesFromPath: (path: string) => EntityReference[];
[locales] 5 files

### EntityRelation -> RowRelation
[doc] website/src/content/docs/docs/frontend/customize-table.md:425:| `defaultValue` | `EntityRelation \| EntityRelation[]` | The related row(s) a new record's form starts with: `new EntityRelation(id, "<target slug>")` 
[doc] website/src/content/docs/docs/frontend/index.md:185:relation as an `EntityRelation` (the value classes `EntityRelation`, `EntityReference`,
[doc] website/src/content/docs/docs/sdk/offline.md:83:version of the SDK, which stored them as classes (`EntityRelation`, `GeoPoint`,
[locales] 15 files

### EntityCustomView -> RowCustomView
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:303:    entityViews?: EntityCustomView[];

### EntityCustomViewParams -> RowCustomViewParams
[app] app/frontend/src/BlogEntryPreview.tsx:3:import type { EntityCustomViewParams } from "@corabase/cms-types";
[app] app/frontend/src/BlogEntryPreview.tsx:16:export function BlogEntryPreview({ modifiedValues }: EntityCustomViewParams) {
[tpl] packages/cli/templates/views/EntityView.tsx.tmpl:8: * The admin hands the component `EntityCustomViewParams`: the collection, the
[tpl] packages/cli/templates/views/EntityView.tsx.tmpl:14:import type { EntityCustomViewParams } from "@corabase/cms-types";
[tpl] packages/cli/templates/views/EntityView.tsx.tmpl:18:export function __COMPONENT__({ collection, row, modifiedValues, formContext }: EntityCustomViewParams) {
[doc] website/src/content/docs/docs/frontend/customizing.md:114:| `entityViews` `Builder` | `EntityCustomViewParams`: `collection`, the saved record (`row`) and its id (`id`), both absent while it is being created, its u
[doc] website/src/content/docs/docs/frontend/entity-views.md:44:import type { EntityCustomViewParams } from "@corabase/cms-types";
[doc] website/src/content/docs/docs/frontend/entity-views.md:46:export function ArticlePreview({ row, modifiedValues }: EntityCustomViewParams) {
[doc] website/src/content/docs/docs/frontend/entity-views.md:61:### EntityCustomViewParams
[doc] website/src/content/docs/docs/frontend/form-layout.md:112:value. It receives the same `EntityCustomViewParams` an
[doc] website/src/content/docs/docs/frontend/form-layout.md:119:import type { EntityCustomViewParams } from "@corabase/cms-types";
[doc] website/src/content/docs/docs/frontend/form-layout.md:122:function OrderForm({ row, modifiedValues }: EntityCustomViewParams) {
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:408:import type { EntityCustomViewParams } from "@corabase/cms-types";
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:419:export default function PostPreview({ modifiedValues }: EntityCustomViewParams) {
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:468:import type { EntityCustomViewParams } from "@corabase/cms-types";
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:474:export default function EditorialNotes({ id }: EntityCustomViewParams) {
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:21:| A tab on every record of a table | `entityViews` in the table's `customizeTable` | `EntityCustomViewParams` | a tab in the record's tab strip
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:171:The component receives `EntityCustomViewParams`:
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:187:import type { EntityCustomViewParams } from "@corabase/cms-types";
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:190:export function AuditTrailView({ collection, row, id, modifiedValues, formContext }: EntityCustomViewParams) {
[locales] 20 files

### EntityRowActionsProps -> RowActionsSlotProps
[doc] website/src/content/docs/docs/frontend/slots.md:102:| `entity.row.actions` | `EntityRowActionsProps` | Per-row actions in collection tables, beside the built-in row tools. Handed the row as the server sends it (`ro
[locales] 5 files

### EntityFieldSlotProps -> RowFieldSlotProps
[doc] website/src/content/docs/docs/frontend/slots.md:103:| `entity.field.before` | `EntityFieldSlotProps` | UI injected before an individual form field. Handed the field's `propertyKey` and `property`, and the record's 
[doc] website/src/content/docs/docs/frontend/slots.md:104:| `entity.field.after` | `EntityFieldSlotProps` | UI injected after an individual form field |
[locales] 5 files

### openEntityMode -> openRowMode
[app] app/frontend/src/cms/users.tsx:19:    openEntityMode: "dialog",
[tpl] packages/cli/templates/template/frontend/src/cms/users.tsx:7:    openEntityMode: "dialog",
[doc] docs/bug-classes.md:1752:| `SplitListView`, `CorabaseRoute`, `DetailViewBinding`, `CollectionViewStartActions`, the two `RouterCollection*StudioView`s, `ConfigControllerProvider`, `DefaultAppBar`, `DefaultDrawer`, 
[doc] website/src/content/docs/docs/frontend/customize-table.md:227:| `openEntityMode` | `"side_panel" \| "full_screen" \| "split" \| "dialog"` | How a record opens. |
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:343:    openEntityMode?: "side_panel" | "full_screen" | "split" | "dialog";
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:393:    openEntityMode="dialog"
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:545:    openEntityMode?: "side_panel" | "full_screen" | "split" | "dialog";
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:577:                openEntityMode="dialog"
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:909:  `pagination`, `inlineEditing`, `exportable`, `openEntityMode`, `form`,
[saas] frontend/src/cms/users.tsx:18:    openEntityMode: "dialog",
[saas] test/plan-corpus-legacy/saas/collections/users.ts:189:        openEntityMode: "dialog",
[locales] 5 files

### entityActions -> rowActions
[app] app/frontend/src/cms/authors.tsx:9:    entityActions: [
[app] app/frontend/src/cms/customers.tsx:9:    entityActions: [
[app] app/frontend/src/cms/exercises.tsx:9:    entityActions: [
[app] app/frontend/src/cms/orders.tsx:9:    entityActions: [
[app] app/frontend/src/cms/posts.tsx:10:    entityActions: [
[app] app/frontend/src/cms/products.tsx:9:    entityActions: [
[app] app/frontend/src/cms/tickets.tsx:8:    entityActions: [
[app] app/frontend/src/cms/users.tsx:8:    entityActions: [
[doc] website/src/content/docs/docs/frontend/customize-table.md:50:    entityActions: [
[doc] website/src/content/docs/docs/frontend/customize-table.md:108:| `entityActions[].onClick` and friends | `row` is the table's `InferRow` |
[doc] website/src/content/docs/docs/frontend/customize-table.md:267:| `entityActions` | `(string \| TableEntityAction)[]` | Actions on a record. An object, or the key of one registered on `<CorabaseCMS entityActions>`. S
[doc] website/src/content/docs/docs/frontend/customize-table.md:485:- [Entity actions](/docs/frontend/entity-actions/): `entityActions` and `updateRecord`
[doc] website/src/content/docs/docs/frontend/customizing.md:101:| A button on a record | `entityActions` in `customizeTable` — see [Entity Actions](/docs/frontend/entity-actions) |
[doc] website/src/content/docs/docs/frontend/entity-actions.md:38:    entityActions: [
[doc] website/src/content/docs/docs/frontend/entity-actions.md:69:registered once on `<CorabaseCMS entityActions>` (or `<Corabase entityActions>`),
[doc] website/src/content/docs/docs/frontend/extending.md:39:| Add a row/context action or entity button | `entityActions` in `customizeTable` | entity | [Entity Actions](/docs/frontend/entity-actions) |
[doc] website/src/content/docs/docs/frontend/extending.md:118:Custom action buttons on individual entities (publish, archive, clone, etc.). Defined per table in `customizeTable`, or registered once on `<Corabase entityAc
[doc] website/src/content/docs/docs/frontend/extending.md:270:- **App-level `entityActions` and `entityViews` are a registry, not defaults:** a table shows one only when its own `entityActions` / `entityViews` in `custom
[doc] website/src/content/docs/docs/frontend/index.md:100:| `entityActions` | Record actions any table can name by `key` in its `entityActions` |
[doc] website/src/content/docs/docs/frontend/index.md:147:| `entityActions` | Entity actions, available to any table that names their `key` in its `entityActions` |
[doc] website/src/content/docs/docs/frontend/panels.md:117:The collection's `entityActions` draw on every row, card and kanban card, as
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:155:    entityActions: [
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:279:    entityActions: [
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:299:`draftChanges` to the `entityActions` of `postsCms`:
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:416:`entityActions` draw on rows, cards and kanban cards alike.
[skl] tooling/corabase-agent-skills/skills/corabase-admin/SKILL.md:1075:These are pre-built `EntityAction` objects that can be added to a collection's `entityActions` array.
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:35:   toolbar button (`Actions`), a record button (`entityActions`), a record tab
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:145:  `browserCallbacks` and `entityActions` are handed. The record's id comes
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:159:  `entityActions` entry with `collapsed: false` in the table's `customizeTable`. Not a column of your own.
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:239:  `entityActions`, the `form.*` slots, or the copyable `Entity.Form` and
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:305:    entityActions?: EntityAction[];
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:868:    entityActions: [
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:910:  `formView`, `includeJsonView`, `entityActions`, `disableDefaultActions`,
[locales] 35 files

### defaultEntityAction -> defaultRowAction
[app] app/frontend/src/cms/customers.tsx:31:    defaultEntityAction: "view",
[app] app/frontend/src/cms/orders.tsx:66:    defaultEntityAction: "view",
[doc] website/src/content/docs/docs/frontend/customize-table.md:228:| `defaultEntityAction` | `"view" \| "edit"` | Whether clicking a record opens it to read or to edit. |
[locales] 5 files

### entityViews -> rowViews
[app] app/frontend/src/App.tsx:72:    const entityViews = React.useMemo(() => [
[app] app/frontend/src/App.tsx:120:                entityViews={entityViews}
[app] app/frontend/src/cms/posts.tsx:86:    entityViews: ["blog_preview"],
[tpl] packages/cli/templates/template/ai-instructions.md:59:The Corabase admin is this project's admin. When the task is an admin, a back-office, an internal tool or a screen for staff (a dashboard, a review or approval 
[tpl] packages/cli/templates/views/EntityView.tsx.tmpl:5: * listed in the `entityViews` of that table's `customizeTable(…)` under
[doc] website/src/content/docs/docs/frontend/customize-table.md:270:| `entityViews` | `(string \| TableEntityView)[]` | Extra tabs on a record. See [Entity views](/docs/frontend/entity-views/). |
[doc] website/src/content/docs/docs/frontend/customizing.md:102:| A tab on a record | `entityViews` in `customizeTable` — see [Entity Views](/docs/frontend/entity-views) |
[doc] website/src/content/docs/docs/frontend/customizing.md:114:| `entityViews` `Builder` | `EntityCustomViewParams`: `collection`, the saved record (`row`) and its id (`id`), both absent while it is being created, its u
[doc] website/src/content/docs/docs/frontend/entity-views.md:25:    entityViews: [
[doc] website/src/content/docs/docs/frontend/entity-views.md:27:        "related",   // registered once on <CorabaseCMS entityViews>
[doc] website/src/content/docs/docs/frontend/entity-views.md:33:`<CorabaseCMS entityViews>` (or `<Corabase entityViews>`), for tabs several tables
[doc] website/src/content/docs/docs/frontend/extending.md:37:| Add an entity tab | `entityViews` in `customizeTable` | entity | [Entity Views](/docs/frontend/entity-views) |
[doc] website/src/content/docs/docs/frontend/extending.md:110:Custom views that appear as tabs in the entity detail page. Defined per table in `customizeTable`, or registered once on `<Corabase entityViews>` (or `<Coraba
[doc] website/src/content/docs/docs/frontend/extending.md:270:- **App-level `entityActions` and `entityViews` are a registry, not defaults:** a table shows one only when its own `entityActions` / `entityViews` in `custom
[doc] website/src/content/docs/docs/frontend/index.md:98:| `entityViews` | Record tabs any table can name by `key` in its `entityViews` |
[doc] website/src/content/docs/docs/frontend/index.md:145:| `entityViews` | Custom entity view tabs, available to any table that names their `key` in its `entityViews` |
[doc] website/src/content/docs/docs/recipes/editorial-publishing.md:183:    entityViews: [
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:3:description: Build a custom back-office screen inside the Corabase admin instead of a separate app — dashboards, review queues, dispatch board
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:21:| A tab on every record of a table | `entityViews` in the table's `customizeTable` | `EntityCustomViewParams` | a tab in the record's tab strip
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:38:`entityViews` of `customizeTable("orders", …)` under `frontend/src/cms/` —
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:141:## A record tab (`entityViews`)
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:155:    entityViews: [
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:226:`<CorabaseCMS entityViews={[{ key, name, Builder }]}>` and named by key from each
[skl] tooling/corabase-agent-skills/skills/corabase-custom-views/SKILL.md:227:table's customization: `entityViews: ["audit-trail"]`.
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:36:   (`entityViews`), a field (`fields.<key>.Field` / `Preview`) — all options of
[skl] tooling/corabase-agent-skills/skills/corabase-customize-admin/SKILL.md:238:  buttons, around tab ids that are URL values. Use `entityViews`,
[skl] tooling/corabase-agent-skills/skills/corabase-studio/SKILL.md:303:    entityViews?: EntityCustomView[];
[skl] tooling/corabase-agent-skills/skills/corabase-tables/SKILL.md:911:  `entityViews`, `Actions`, `components`, `browserCallbacks`.
[locales] 30 files

### hideFromEntityViews -> hideFromRowViews
[app] app/frontend/src/cms/tags.tsx:8:    hideFromEntityViews: true,
[doc] docs/bug-classes.md:1814:| `ADMIN_COLLECTION_KEYS` count gate | **RED** — the same merge added `hideFromEntityViews` to the list, correctly sorted, and left the tripwire at 40. |
[doc] website/src/content/docs/docs/collections/relations-in-the-admin-panel.md:103:- **A table with `hideFromEntityViews`** in its `customizeTable` is not offered
[doc] website/src/content/docs/docs/frontend/customize-table.md:166:| `hideFromEntityViews` | `boolean` | Not offered as a tab on the records of tables that relate to it. |
[locales] 10 files

### includeEntityLink -> includeRowLink
[doc] website/src/content/docs/docs/collections/relations-in-the-admin-panel.md:118:            includeEntityLink: true,
[doc] website/src/content/docs/docs/collections/relations-in-the-admin-panel.md:135:| `includeEntityLink` | Show a link that opens the related row. |
[doc] website/src/content/docs/docs/frontend/customize-table.md:429:| `includeEntityLink` | `boolean` | Show a link that opens the related row. |
[locales] 10 files
