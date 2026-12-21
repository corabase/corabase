---
name: corabase-customize-admin
description: How to customize the Corabase admin panel by writing React components — singletons and settings pages, per-user settings, dashboards, custom pages, master-detail pages, approval queues, bulk actions, toolbar buttons, record buttons and tabs, new collection view modes (calendar, map, gallery), custom fields, replacing the login screen or any built-in part, and rebranding it (brand colour, fonts, corners, surfaces, logo, light/dark mode). Use this skill whenever a user asks for something the admin does not do out of the box, before reaching for configuration options.
---

# Customizing the Corabase admin

The admin is built from parts you can use yourself. **Customizing it means
writing an ordinary React component and putting it in a place.** Do not look
for a configuration flag for the feature (there is no `singleton: true`, no
`calendar` view type, no `bulkEdit` option) — build it.

There are three things to know:

1. **Building blocks** you render: `CollectionPanel`, `RowForm`,
   `FormField`, `RowDetail`, `FieldValue`, `CollectionsProvider`,
   `CorabaseAuthGate` (`@corabase/cms`), `LoginView`
   (`@corabase/app`) and the UI kit (`@corabase/ui`: `SplitView` for
   master-detail, `KpiGrid` / `KpiTile` / `ChartCard` / `BarChart` /
   `TimeSeriesChart` for figures, and `Button`, `Card`, `Typography`,
   `TextField`, `Select`, `Chip`, `Container`, …).
   `CollectionPanel` takes data and components, not flags: `fields` (the
   fields it shows, in order), `toolbar` (`null`, or a `CollectionToolbar`
   composed of `CollectionSearchBar`, `CollectionFiltersButton`,
   `CollectionViewModeToggle`, `CollectionAddButton`), `onRowClick` (the
   row, as `useRows` reads it, instead of opening it), `viewMode`, `highlightedIds`,
   `collectionOverrides`, `sort`, `limit`, `title`.
2. **Hooks**: `useRows`, `useRow`, `useRowCount`, `useAggregate`,
   `useRowWrites` for data, `useCorabaseContext().data` for the same rows outside
   React state, then `useAuthController`, `useSnackbarController`,
   `usePermissions` (`@corabase/app`); `useSidePanel`, `useUrlController`,
   `useCollectionRegistryController`, `resolveSelection` (`@corabase/cms`).
3. **Places**: a page (`<CorabaseCMS views>`), a collection view mode
   (`collectionViews` + `customViews` in the table's `customizeTable`), a
   toolbar button (`Actions`), a record button (`rowActions`), a record tab
   (`rowViews`), a field (`fields.<key>.Field` / `Preview`) — all options of
   `customizeTable<typeof table>("slug", { … })` in `frontend/src/cms/`,
   components imported by value — and slots: something beside a built-in part,
   or a built-in part's own slot to replace or wrap it, both
   `{ slot, Component }` entries in `<Corabase slots>` (or in a table's
   `customizeTable` `slots`, for the places drawn inside its collection).

## First, the `customizeTable` pass

The admin derived from the tables is a draft: every column, ids, foreign keys
and raw JSON included. Before building anything custom, and before calling an
admin done, give each table a `frontend/src/cms/<table>.tsx`:

1. **Title:** `display: { title: "<column>" }`, a name, title or email column,
   or a key inside a JSON column (`"data.name"`). A relation is never picked on
   its own; a table with no text column is titled by its id until you set one.
2. **Columns:** `listFields: [...]`, what the table and the list show, in order.
3. **Hide the machinery:** `fields: { <column>: { hidden: true } }` for foreign
   keys, order keys, tokens and raw JSON. `hidden` keeps a field out of the
   views and off the record; `hiddenInForm` only off the record.
4. **Labels:** `name` where the derived label reads as a column name;
   `enumLabels` (label and colour) on every enum.
5. **JSON columns:** a cell shows the first four top-level keys; name the ones
   that matter in `fields: { <column>: { previewFields: [...] } }`, or give it a
   `Preview` component.
6. **Look at it** in the running admin: as a table, as a list, and one record.

A computed column (`additionalFields`) is the table's; the record shows one only
where `form.sections` or `form.sidebar` names it.

## Changing the look is tokens, not components

A request to rebrand the admin (brand colour, fonts, corners, a warmer dark
theme, the logo) is **not** a component job. Override tokens in
`frontend/src/index.css`, after the imports:

```css
@theme {
    --color-primary: #16a34a;   /* buttons, links, focus, charts, selection */
    --font-sans: "Manrope Variable", ui-sans-serif, system-ui, sans-serif;
    --font-headers: "Manrope Variable", ui-sans-serif, system-ui, sans-serif;
    --radius-lg: 4px;           /* controls, menus */
    --radius-xl: 6px;           /* cards, dialogs */
}
.dark { --surface-frame: #0d0b09; --surface-card: #1b1814; }  /* role surfaces: :root for light, .dark for dark */
```

`--color-primary-light/-dark/-bg` and `--color-on-primary` (black or white
ink, whichever reads on the primary) are derived; do not set them unless
asked. The logo and name are `<CorabaseShell title logo logoDark>`; the same
logo shows on the sign-in screen. Forcing one theme is a `modeController` on
`<Corabase>` plus `class="dark"` on `<html>`. Never write the brand colour as a
literal in a component: use `bg-primary` / `text-primary`. Reference:
`/docs/frontend/theming`.

## Start from a recipe

Tested recipes ship inside the installed package. **Read the matching one
before writing anything** — it uses the APIs of the version the project has:

```
node_modules/@corabase/cms/recipes/README.md         ← the full reference
node_modules/@corabase/cms/recipes/site-settings.tsx  ← singleton / settings page
node_modules/@corabase/cms/recipes/my-preferences.tsx ← per-user settings (record keyed by uid)
node_modules/@corabase/cms/recipes/bulk-set-status.tsx ← toolbar action over selected rows
node_modules/@corabase/cms/recipes/approval-queue.tsx ← Approve / Reject on every row and card, a count of what is left
node_modules/@corabase/cms/recipes/master-detail.tsx  ← a list beside the picked record's form (SplitView)
node_modules/@corabase/cms/recipes/calendar-view.tsx  ← a new collection view mode
node_modules/@corabase/cms/recipes/orders-dashboard.tsx ← KPI tile and bar chart over a count and an aggregate
node_modules/@corabase/cms/recipes/custom-login.tsx   ← replacing a built-in screen
```

Copy the closest recipe into the project's frontend, rename, adapt. Recipes
import only package entry points, so they compile as copied.

## Rules

- **A singleton is a normal table + a page with `RowForm` at a
  fixed `id`.** The form creates the record under that id on first save;
  nothing needs seeding. Hide its collection from navigation with
  `hideFromNavigation: true` in the table's `customizeTable`.
- **A form showing some fields, or laid out your way, is `RowForm`
  with `fields` or `FormField` children** (0.29+) — not a form of your own.
  `fields={["name", "status"]}` shows those, in that order.
  `<RowForm collection="orders" id={id}><div>…<FormField name="status"/>…</div></RowForm>`
  is your own JSX; each `FormField` draws one field with the form's label,
  size and rules. `compact` is the dense form for a side card. The form
  validates only the fields it shows, and refuses to create a record (naming the
  fields) when a required field without a default is left out — show it, or
  give it a default. `collectionOverrides` changes the collection for that form
  only.
- **A record to read, not edit, is `RowDetail`** (0.29+), with the same
  `collection`, `id`, `fields` and `collectionOverrides` as the form. It
  hides what the form hides: a field a `conditions.hidden` rule hides for that
  record, or one the user may not read.
- **One value in your own JSX is `<FieldValue collection="orders"
  field="status" value={order.status}/>`** (0.29+), not a hand-formatted
  string. It takes the value as the server sends it — a belongsTo as its
  foreign key, `field="customer" value={order.customerId}` — and draws the enum
  chip, the date in its timezone or the relation's title as the admin does. The
  collection must be registered above it.
- **Read with `useRows` / `useRow` / `useRowCount` / `useAggregate`, write with
  `useRowWrites`** (0.29+). Their rows are the server's rows — exactly the
  table's columns (`row.id` only where the table has an `id` column), dates
  as ISO strings, a belongsTo as its foreign-key column (`customerId`), and a
  relation the admin loaded nested under its name (`row.customer`, exactly the
  customer's columns), as REST's `include` returns it — the same shape as `client.data`, `context.data`,
  `resolveSelection({ selection, data: context.data, collection })`,
  `CollectionPanel`'s `onRowClick`, a view mode's `tableController.rows`, a
  collection action's `selectionController.selection` and what
  `browserCallbacks` and `rowActions` are handed. The record's id comes
  beside its row, as a string: `id` beside a `row`, `ids` beside `rows` at the
  same positions (`tableController.ids[i]`; `resolveSelection` returns
  `{ rows, ids }`). Write and open with it, never `String(row.id)` — a
  table keyed by another column has no `row.id`. A write is the record
  form's save: `browserCallbacks`, then the server's table hooks and row-level
  security, and every view of the collection reads it again; a write through
  `context.data` is the same. An `Entity` (`{ id, path, values }`) is only what
  a copy of one of the admin's own parts is handed. Don't call `fetch` on the
  REST API from admin code.
- **A button on every row and card of one panel is its `renderRowActions`**:
  `renderRowActions={(row, id) => <Button size="small" onClick={…}>Ship</Button>}`
  — the table's last column, beside the actions on a list row, a card and a
  kanban card. An action every view of the collection offers is an
  `rowActions` entry with `collapsed: false` in the table's `customizeTable`. Not a column of your own.
- **A list beside the picked record is `SplitView`** with a `CollectionPanel`
  (`onRowClick`, `highlightedIds`) as `master` and a `RowForm` or
  `RowDetail` as `detail`. It lays out by its container's width, so it
  drills down in a narrow frame by itself; give its parent a height.
- **Draw with `@corabase/ui`** so the page matches the admin (see the
  `corabase-design-language` skill). For KPIs and charts, use the metric blocks
  from `@corabase/ui` (`KpiGrid`, `KpiTile`, `ChartCard`, `BarChart`,
  `TimeSeriesChart`) and let the database compute the numbers: `useRowCount`
  and `useAggregate` (`count`/`sum`/`avg`/`min`/`max`, grouped), never a
  reduce over rows read into the browser. For figures one aggregate cannot
  express, `useInsightData` from `@corabase/plugin-insights` runs SQL on the
  server — the `corabase-dashboards` skill is the whole method.
- **When a built-in part almost fits, wrap or replace it** through its part
  slot: `<Corabase slots={[{ slot: "row.form", Component }]}>`, or `slots` in
  the table's `customizeTable` for one table. The names are the type
  `PartSlotName` from `@corabase/cms`, and your component is handed
  `SlotComponentProps<"row.form">`: the original's props and
  `OriginalComponent`, the original itself. Prefer rendering
  `OriginalComponent` inside yours: you keep it and still get its fixes on
  upgrade. When wrapping is not enough, copy the original and change the copy —
  see "Copying a built-in part" below.
- **Server-side behaviour (validation that must hold, derived fields, side
  effects) belongs in the table's `hooks` (or a column's `.transform()`) in
  `backend/schema/`**, not only in a component — see the `corabase-tables`
  skill.

## Copying a built-in part

The npm packages ship `dist`, not source. The source of a part, at the version
the project has, is in https://github.com/corabase/corabase at tag
`v<installed version>` (read the version from `node_modules/@corabase/cms/package.json`).
The table and the copyability below are 1.0+; a file may sit elsewhere at
another tag — find it by its `useSlotComponent("<slot>", Default)` call (before
1.0, `useComponentOverride("<Name>", Default)`, with the 0.x override name).


| Part slot | Default component | Source file |
|---|---|---|
| `auth.login` | `LoginView` | `packages/app/src/components/LoginView/LoginView.tsx` |
| `collection.action-bar` | `CollectionViewActions` | `packages/cms/src/components/CollectionViewBinding/CollectionViewActions.tsx` |
| `collection.card` | `RowCardBinding` | `packages/cms/src/components/CollectionViewBinding/EntityCardBinding.tsx` |
| `collection.empty-state` | `DefaultCollectionEmptyState` | `packages/cms/src/components/CollectionViewBinding/DefaultCollectionEmptyState.tsx` |
| `collection.filter-field` | `DefaultFilterField` | `packages/cms/src/components/SelectableTable/filters/FilterFieldBinding.tsx` |
| `collection.table` | `CollectionTableBinding` | `packages/cms/src/components/CollectionTableBinding/CollectionTableBinding.tsx` |
| `collection.view` | `CollectionViewBinding` | `packages/cms/src/components/CollectionViewBinding/CollectionViewBinding.tsx` |
| `form.action-bar` | `EditFormActions` | `packages/cms/src/components/EditFormActions.tsx` |
| `home.collection-card` | `NavigationCardBinding` | `packages/cms/src/components/HomePage/NavigationCardBinding.tsx` |
| `home.page` | `ContentHomePage` | `packages/cms/src/components/HomePage/ContentHomePage.tsx` |
| `navigation.group` | `DrawerNavigationGroup` | `packages/cms/src/components/DrawerNavigationGroup.tsx` |
| `navigation.item` | `DrawerNavigationItem` | `packages/cms/src/components/DrawerNavigationItem.tsx` |
| `row.detail` | `DetailViewBinding` | `packages/cms/src/components/DetailViewBinding.tsx` |
| `row.form` | `RowFormBinding` | `packages/cms/src/form/EntityFormBinding.tsx` |
| `row.missing-reference` | `DefaultMissingReference` | `packages/cms/src/components/DefaultMissingReference.tsx` |
| `row.preview` | `RowPreviewBinding` | `packages/cms/src/components/EntityPreviewBinding.tsx` |
| `row.side-panel` | `SidePanelBinding` | `packages/cms/src/components/SidePanelBinding.tsx` |
| `shell.app-bar` | `DefaultAppBar` | `packages/cms/src/components/DefaultAppBar.tsx` |
| `shell.drawer` | `Drawer` | `packages/cms/src/components/app/Drawer.tsx` |
| `studio.home` | `StudioHomePage` | `packages/studio/src/components/StudioHomePage.tsx` |

`shell.drawer`'s default is a thin wrapper: the drawer itself is
`DefaultDrawer`, in `packages/cms/src/components/DefaultDrawer.tsx`, and copies
the same way.

To copy one: put the file in the project's frontend, rewrite each relative
import (`../hooks/…`, `./drawer_expansion`, …) to `@corabase/cms` or
`@corabase/app` — everything the file imports is exported from one of them —
change what you came to change, and put the copy in the part's slot in
`<Corabase slots>` (or in a table's `customizeTable` `slots`, for the parts
drawn inside a collection: `collection.*`, `row.*` and `form.action-bar`).
Keep the copy small: change the part, not its neighbours.

Four parts are deliberately **not** copyable, because what they import are
internals of a composition, not building blocks. Do not try to export or
reimplement those internals; customize around them:

- **`collection.view`** — every view mode with inline editing, the popup field
  editor, the delete dialog and the view mode's URL state. Replace one of its
  parts instead (`collection.table`, `collection.card`,
  `collection.action-bar`, `collection.empty-state`, all copyable), add a view
  mode with `collectionViews`, or wrap it by rendering `OriginalComponent`.
- **`row.detail`** — the record view: identity bar, tabs, inspector, split-list
  buttons, around tab ids that are URL values. Use `rowViews`,
  `rowActions`, the `form.*` slots, or the copyable `row.form` and
  `form.action-bar` parts.
- **`home.page`** — copyable except its drag-and-drop reordering. A home page of
  your own composes `NavigationGroup`, `NavigationCardBinding` and
  `FavouritesView` (`@corabase/cms`) over
  `useNavigationStateController().topLevelNavigation`; to add to the stock one,
  use the `home.cards` slot.
- **`studio.home`** — reads Studio's own admin client, which
  `@corabase/studio` does not export. Its cards come from Studio's tools: add
  one rather than copying the page.

