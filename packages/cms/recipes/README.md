# Customizing the Corabase admin

The admin is built from parts you can use yourself. To customize it, you write
an ordinary React component and put it in a place. There is nothing else to
learn: **building blocks** you render, **hooks** for data and the rest of the
app, and **places** to put a component.

If a building block does not do what you need, copy its source into your project
and change it — every component here is plain React over the hooks below.

Each recipe in this folder is a working file with a test in the Corabase
repository (`packages/cms/test/recipes`). They import only the packages listed
here, so you can copy one into your project as-is. This folder ships inside
`@corabase/cms`, so the recipes in `node_modules/@corabase/cms/recipes`
always match the version you have installed.

## Recipes

| Recipe | What it shows |
|---|---|
| [Site settings singleton](site-settings.tsx) | One settings record on its own page, created on first save. A page + `RowForm` at a fixed id. |
| [Per-user preferences](my-preferences.tsx) | Each user edits their own record, keyed by their uid. |
| [Bulk set status](bulk-set-status.tsx) | A toolbar button that updates every selected row with `useRowWrites`. |
| [Approval queue](approval-queue.tsx) | The rows waiting for review, Approve and Reject on every row and card (`rowActions` through `collectionOverrides`), and a live count (`useRowCount`). |
| [Master-detail](master-detail.tsx) | `SplitView`: a `CollectionPanel` (`fields`, `onRowClick`, `highlightedIds`) beside the picked row's `RowForm` (`fields`); in a narrow container the form covers the list. |
| [Calendar view](calendar-view.tsx) | A new view mode for a collection: rows on a month grid. |
| [Orders dashboard](orders-dashboard.tsx) | A total (`useRowCount`) and a count per status (`useAggregate`), drawn with `KpiTile` and `BarChart`; the total opens the collection (`KpiTile` `href` + `onClick`) and each bar opens it filtered to that status. |
| [Custom login screen](custom-login.tsx) | Replacing a built-in screen through its slot, `auth.login`. |

## Which part for which job

| To… | Use |
|---|---|
| Show a collection: table, cards, board, its toolbar and record panel | `CollectionPanel`: `fields` for the columns, `where` to narrow it, `orderBy`, `toolbar` (`"compact"`, `"none"`, or composed) |
| Do something with the row clicked, instead of opening it | `CollectionPanel` `onRowClick(row, id)` |
| A button on every row or card (Approve, Ship) | `CollectionPanel` `renderRowActions={(row, id) => <Button…/>}` |
| Edit one record, or some of its fields | `RowForm` with `id`, and `fields`, or `FormField` children; `compact` for a side card |
| Show one record read-only | `RowDetail` |
| Show one value of a row in your own JSX | `FieldValue` |
| A list beside the picked record, folding to drill-down when narrow | `SplitView` (master-detail recipe) |
| A button on every row and card | `rowActions`: the collection's `admin.rowActions`, or one panel's `collectionOverrides.rowActions` |
| Read rows, one row, a count or an aggregate | `useRows`, `useRow`, `useRowCount`, `useAggregate` |
| Create, change or delete rows | `useRowWrites` |
| KPI figures and charts | `KpiGrid` + `KpiTile`, `ChartCard` + `BarChart` / `TimeSeriesChart`, fed by `useRowCount` / `useAggregate` |

## Building blocks

Components you render anywhere under `<Corabase>` and a router.

| Name | Package | What it is |
|---|---|---|
| `CollectionPanel` | `@corabase/cms` | A collection's table, cards, board or custom view, with its toolbar, filters and record panel. `collection="orders"` names it. `fields` picks what it shows, `where` which rows it holds (as `useRows` takes it, and following state), `orderBy` their order, `renderRowActions` your JSX on every row and card, `toolbar` replaces or removes its toolbar, `onRowClick` takes the clicked row, as `useRows` reads it, instead of opening it. It sizes to its rows. |
| `CollectionToolbar` | `@corabase/cms` | A collection panel's toolbar, for its `toolbar` prop: the full one, or `start` / `end` holding `CollectionSearchBar`, `CollectionFiltersButton`, `CollectionViewModeToggle` and `CollectionAddButton`. |
| `RowForm` | `@corabase/cms` | One record's form: loads it, validates, saves. `collection="orders"` names a registered collection; a collection value works too. `FormField` children lay it out your way, and `compact` makes it dense. Given an id no record has yet, it creates it there. `fields` shows some fields, in order; `collectionOverrides` changes the collection for this form only. It validates only the fields it shows. |
| `FormField` | `@corabase/cms` | One field of the record form it sits in, by property name: `<FormField name="status"/>`, inside `RowForm`, as its children, or a `formView.Builder`. |
| `RowDetail` | `@corabase/cms` | One record, read-only, drawn as the admin's record page draws it. Takes `fields` and `collectionOverrides` like `RowForm`, and leaves out what the form leaves out: a field a `conditions.hidden` rule hides for this record, or one the user may not read. |
| `FieldValue` | `@corabase/cms` | One value of a row as the server sends it (`useRows`, `client.data`), drawn as the admin draws it: `<FieldValue collection="orders" field="status" value={order.status}/>`; a belongsTo's foreign key (`field="customer" value={order.customerId}`) draws the related record's title. An enum is its chip, a date is in its timezone, a belongsTo is read from its foreign-key column and shown as its target's title. |
| `CollectionsProvider` | `@corabase/cms` | Makes collections known to the blocks in a page of your own that has no admin shell around it. |
| `SplitView` | `@corabase/ui` | Master beside detail when its own container is wide (768px+), the detail over the master under a back bar when narrow. `master`, `detail` (absent or `false`: the master alone), `selected`, `onClearSelection`, `detailTitle`. Fills its parent, so give the parent a height. |
| `KpiGrid` | `@corabase/ui` | Two to four `KpiTile`s across, as its own width allows. |
| `KpiTile` | `@corabase/ui` | One headline figure: `label`, `value`, `loading`, `error` (an `Error`), and `previous` for the change. |
| `ChartCard` | `@corabase/ui` | A chart's card: `title`, `icon`, `headline`, `action`. |
| `BarChart` | `@corabase/ui` | Categories by size: `bars` (`{ key, label, value }[]`), `onBarClick` makes each bar a button. `loading` / `error` / no bars draw in its place. |
| `TimeSeriesChart` | `@corabase/ui` | Values over time: `series` (`{ id, label, points: { at, value }[] }[]`), `at` a `Date` or an ISO string. |
| `CorabaseAuthGate` | `@corabase/cms` | Shows the login screen until someone is signed in, then its children. |
| `LoginView` | `@corabase/app` | The built-in login screen, to frame or reuse. |
| `Button` | `@corabase/ui` | And `Card`, `Typography`, `TextField`, `Select`, `Chip`, `Container`, … — the UI kit the admin is drawn with. Use it so your pages look like the rest. |

## Hooks

| Name | Package | What it gives you |
|---|---|---|
| `useRows` | `@corabase/app` | `useRows("orders", { where, orderBy, limit, searchString })` → `{ rows, total, hasMore, loadMore, loading, error, refresh }`. Rows in the server's shape (see the facts below), kept current after every write. |
| `useRow` | `@corabase/app` | `useRow("orders", id)` → `{ row, loading, error, refresh }`. |
| `useRowCount` | `@corabase/app` | `useRowCount("orders", where)` → `{ count, loading, error }`, counted by the data source. |
| `useAggregate` | `@corabase/app` | `useAggregate("orders", { select: [{ fn: "count" }], groupBy: ["status"], orderBy: ["count", "desc"] })` → `{ result, loading, error }`: one row per group, each aggregate under its alias (`count`, `sum_total`). Computed by the data source; `error` says so where it cannot. |
| `useRowWrites` | `@corabase/app` | `{ create, update, remove, saving, error }`: `update("orders", id, { status: "shipped" })`. Each write is the record form's save: the collection's `browserCallbacks` run, then the server's callbacks and rules, and every view of the collection reads it again. |
| `useCorabaseContext` | `@corabase/app` | The context: `context.data.table("orders").find / findById / create / update / delete`, outside React state. Rows as the hooks return them; a write runs the collection's `browserCallbacks` and refreshes its views, as `useRowWrites` does. |
| `usePermissions` | `@corabase/app` | `canCreate(collection, path)`, `canEdit(collection, path, row)`, `canDelete(collection, path, row)`: what the signed-in user may do, by the collection's rules. |
| `useAuthController` | `@corabase/app` | The signed-in `user` (uid, roles), and sign-in / sign-out. |
| `useSnackbarController` | `@corabase/app` | `open({ type, message })` for a toast. |
| `useSidePanel` | `@corabase/cms` | Open any record in the side panel: `open({ path, id })`. |
| `useUrlController` | `@corabase/cms` | Admin URLs and navigation: `buildUrlCollectionPath`, `navigate`. |
| `useCollectionRegistryController` | `@corabase/cms` | Look up a collection by slug: `getCollection("orders")`, once `initialised`. |
| `resolveSelection` | `@corabase/cms` | Turn a table selection — ticked rows or "all matching" — into the rows and their ids: `const { rows, ids } = await resolveSelection({ selection, data: context.data, collection })`. |
| `useElementWidth` | `@corabase/ui` | `[ref, width]`: an element's own width, to lay out by its container rather than the window. |

## Places

| To add… | Put a component in | Recipe |
|---|---|---|
| A page | `<CorabaseCMS views={[{ slug, name, icon, view }]}>` | site settings, dashboard, master-detail |
| A view mode for a collection | `collectionViews={[{ key, name, Builder }]}` + `admin.customViews: ["key"]` | calendar view |
| A button in a collection's toolbar | `admin.Actions: [Component]` | bulk set status |
| A button on a record, and on every row and card | `admin.rowActions: [{ key, name, icon, onClick, collapsed: false }]`, or for one panel `collectionOverrides.rowActions` | approval queue |
| A tab on a record | `admin.rowViews: [{ key, name, Builder }]` | |
| How one field is edited or shown | `admin.Field` / `admin.Preview` on the property | |
| Something beside a built-in part | `<Corabase slots={[{ slot, Component }]}>` (`home.cards`, `form.after`, `collection.toolbar`, …) | |
| A replacement for a built-in part | `<Corabase slots={[{ slot: "auth.login", Component }]}>`, a part slot: render the `OriginalComponent` it hands you to keep the original inside yours | custom login |
| Either, for one collection only | `slots` in its `customizeTable`, on top of the app's | |

## What each place hands your component

| Place | Your component receives |
|---|---|
| A page (`views`) | Nothing: read what you need with the hooks. It renders inside the admin's router, so `useUrlController().navigate(…)` (or `react-router`) works. |
| A view mode `Builder` | `CollectionCustomViewParams`: `collection`, `path`, `tableController` (its `rows` are the rows the toolbar's search and filters select, `ids` their ids at the same positions; `loading`, `error`, …), `onRowClick(row)` to open a row the way the collection opens rows, `selectionController`, `highlightedIds`, `emptyComponent`. |
| `admin.Actions` | `CollectionActionsProps`: `path`, `collection`, `selectionController` (`hasSelection`, `selection`, `isSelected(id)`, `setSelectedRows(rows)`, `clearSelection()`), `tableController` (`rows`, `ids`), `openNewDocument(defaults?)`. `context`, whose `data` reads rows. Turn `selection` into rows and their ids with `const { rows, ids } = await resolveSelection({ selection, data: context.data, collection })` — it may stand for "every row matching the filter", not only the ticked ones. |
| `rowActions` `onClick` | `RowActionClickProps`: `row` (the record, as the server sends it), `id`, `path`, `collection`, `context`, `view` (`"collection"` or `"form"`). |
| `admin.rowViews` `Builder` | `RowCustomViewParams`: `collection`, the saved record (`row`) and its id (`id`), both absent while it is being created, the form's values with unsaved edits (`modifiedValues`) and the form (`formContext`). |
| `auth.login` | `{ authController, logo, logoDark }`, and `OriginalComponent`. Sign in with `authController.emailPasswordLogin?.(email, password)` (optional: present when email sign-in is enabled); a failure throws and is also on `authController.authProviderError`. Once `authController.user` is set the admin replaces your screen by itself. |
| Any slot | Its props, typed by name: `SlotComponentProps<"row.form">` from `@corabase/cms`. A part slot adds `OriginalComponent`, what your component stands in for. |

## Facts that save a trip to the source

- **Rows are the server's rows** wherever your code asks for them: `useRows`,
  `useRow`, `useRowWrites`' results, `context.data`, `resolveSelection`,
  `CollectionPanel`'s `onRowClick`, `client.data` — and what a collection's
  `browserCallbacks`, its `rowActions`, `admin.display` resolvers,
  `additionalFields`, entity views, a form's `context.row`, a view mode
  `Builder`'s `tableController.rows`, a collection action's selection and the
  slots are handed. A row is a flat object, exactly the table's columns (an
  `id` column as `row.id`, with its type), a date as an ISO string (`"2026-11-08"` for a `columnType:
  "date"` column, a full timestamp otherwise), and a belongsTo relation as its
  foreign-key column (`customerId`). A relation the admin loaded arrives nested
  under its name, as REST's `include` returns it (`row.customer` is the
  customer's row, exactly its columns, beside `customerId`). Draw a value with
  `<FieldValue collection="orders" field="customer" value={row.customerId}/>` rather than
  formatting it yourself.
- **A row's id is handed beside it**, as a string (a composite key's parts
  joined by `:::`): `id` beside a `row`, and `ids` beside `rows` at the same
  positions — `tableController.ids[i]` is the id of `tableController.rows[i]`;
  a selection and `resolveSelection` hand `{ rows, ids }`. Write and open with
  that id, not `String(row.id)`: a collection keyed by another column has no
  `row.id`.
- **`where` and `orderBy`** are the same everywhere: `{ status: ["==",
  "paid"], total: [">", 100] }` and `["createdAt", "desc"]`.
- **An `AdminRow` is the admin's own record**, handed only to a copy of one of
  its parts (`collection.table`, `collection.card`). It is `{ id, path, values }`: fields
  are on `entity.values`, and there dates are `Date` objects and a relation an
  `RowRelation`. `getDatePropertyTimezone(property)` names the zone the
  admin shows any date property in.
- **Defaults for a new record:** a property's `defaultValue` applies everywhere a
  record is created; `RowForm`'s `defaultValues` apply to that form only,
  on top of them.
- **Enum fields:** the values are the column's (`col.enum(["draft", …])` on
  `defineTable`); their labels and colours are `fields.status.enumLabels` in
  `customizeTable` (the site-settings and per-user recipes declare both halves).
- **A record keyed by its user:** `id={useAuthController().user?.uid}`.

The part slots — the places that hold one built-in part — are `shell.app-bar`,
`shell.drawer`, `navigation.item`, `navigation.group`, `home.page`,
`home.collection-card`, `studio.home`, `auth.login`, `collection.view`,
`collection.table`, `collection.card`, `collection.empty-state`,
`collection.action-bar`, `collection.filter-field`, `row.form`,
`form.action-bar`, `row.detail`, `row.side-panel`, `row.preview` and
`row.missing-reference`. Every slot name, with the props it hands, is the type
`SlotRegistry`, exported by `@corabase/cms`. A collection puts a component in
any slot drawn inside its views (`collection.*`, `row.*`, `form.*`, `field.*`,
`kanban.*`) for itself alone with `slots` in its `customizeTable`.

## Copying a built-in part

A copy of a built-in part compiles in your project once its relative imports
point at `@corabase/cms` and `@corabase/app`: everything it imports is a public
export. Put the copy in the part's slot. That holds for every part except
four, and the four are deliberate.

- **`collection.view`** is the composition of every view mode — list, table,
  cards, board, split — with inline editing, the popup field editor, the delete
  dialog and the view mode's URL state. What it imports is those modes'
  internals. Replace one part of it instead (`collection.table`,
  `collection.card`, `collection.action-bar`, `collection.empty-state`, which
  all copy), add a view mode of your own with `collectionViews`, or wrap it by
  rendering the `OriginalComponent` it hands you.
- **`row.detail`** is the record view's composition: identity bar, tabs,
  inspector and the split list's buttons, around tab ids that are URL values.
  Customize a record with `admin.rowViews`, `admin.rowActions`, the
  `form.*` slots, or the `row.form` and `form.action-bar` part slots, whose
  parts copy.
- **`home.page`** copies but for its drag-and-drop reordering of cards and
  groups, which has no API of its own to export. A home page of your own
  composes `NavigationGroup`, `NavigationCardBinding` and `FavouritesView` over
  `useNavigationStateController().topLevelNavigation`; to add to the stock one,
  use the `home.cards` slot.
- **`studio.home`**, Studio's landing page, reads Studio's own admin client,
  which `@corabase/studio` does not export. Its cards come from Studio's
  tools: add one with `<CorabaseStudio devViews>` rather than copying the page.

`pnpm report:override-copyability` in the Corabase repository lists what each
part imports that is not public, and a test there fails when a part that copies
stops copying.
