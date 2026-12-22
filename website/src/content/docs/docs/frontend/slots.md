---
title: Slots
sidebar_label: Slots
description: Reference for every slot in Corabase — the named places where your own component goes, beside a built-in part or in its place.
---

## Overview

Slots are the named places where you put your own React component: one way, a `{ slot, Component }` entry, for every place. Each slot's name types the props your component is handed. Corabase has 46: 26 that add to a part — the home page, navigation, collection views, row forms, the app bar, and more — and 20 [part slots](#part-slots) that hold one built-in part, where your component replaces or wraps it.

Every slot in the table below is rendered. If you register a component for one and see nothing, the fault is in your component or its props, not in the slot — `UNRENDERED_SLOTS` in `@corabase/cms-types` is empty, and a test derives that list by scanning for render sites, so a slot cannot be declared here without one again.

## Usage

### Via `<Corabase>` prop

```tsx no-verify
<Corabase
    client={client}
    slots={[
        {
            slot: "navigation.footer",
            Component: MyNavigationFooter,
            order: 10
        },
        {
            slot: "collection.actions",
            Component: BulkExportButton
        }
    ]}
>
```

### Via `customizeTable`, for one table

<span class="since-badge" data-since="0.43">Since 0.43</span>

A slot drawn inside a collection (`collection.*`, `row.*`, `form.*`,
`field.*`, `kanban.*`) also takes components from one table's `slots`, on top
of the app's:

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### Via plugin

```typescript
const myPlugin: CorabasePlugin = {
    key: "my-plugin",
    slots: [
        {
            slot: "home.cards",
            Component: AnalyticsCard,
            order: 20
        }
    ]
};
```

:::note
`order` controls rendering order — lower values render first. The default is `50`.
:::

## Available Slots

#### Home Page

| Slot | Props Type | Description |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Actions in the home page header |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Additional cards on the home page |
| `home.children.start` | `PluginGenericProps` | Content at the start of the home page |
| `home.children.end` | `PluginGenericProps` | Content at the end of the home page |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Compact widget inside a home page collection card |
| `home.collection.actions` | `PluginHomePageActionsProps` | Actions on home page collection cards |

#### Navigation

| Slot | Props Type | Description |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Below the logo in the sidebar drawer |
| `navigation.footer` | `NavigationSlotProps` | Above the collapse toggle at the bottom of the drawer |

#### Collection View

| Slot | Props Type | Description |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | End-side toolbar actions (after collection `Actions`) |
| `collection.actions.start` | `CollectionActionsProps` | Start-side toolbar actions (alongside filters) |
| `collection.header.action` | `CollectionHeaderActionProps` | Column header action buttons |
| `collection.add-column` | `CollectionAddColumnProps` | "Add column" area in table header |
| `collection.error` | `CollectionErrorProps` | Error state display for a collection |
| `collection.toolbar` | `CollectionToolbarProps` | Extra widgets inside the collection toolbar row |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widgets above the collection table |

Where a collection slot is handed the view's `tableController` or
`selectionController`, they speak rows as the server sends them:
`tableController.rows` (with their ids at the same positions in
`tableController.ids`, `loading`, `error` and the toolbar's filter, search and
sort), and a selection by id — `selection` is
`{ type: "rows", ids, rows }` or `{ type: "query", query, excludedIds, count }`,
and `isSelected(id)` asks about one row.

#### Entity / Form

| Slot | Props Type | Description |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Actions in the entity form action bar. Handed the record's `id` (absent while it is new), `path`, `status`, `collection` and `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Actions above the form action bar |
| `form.before` | `PluginFormActionProps` | Content before the form title/field list |
| `form.after` | `PluginFormActionProps` | Content after the form field list |
| `row.actions` | `RowActionsSlotProps` | Per-row actions in collection tables, beside the built-in row tools. Handed the row as the server sends it (`row`), its `id`, `path`, `collection`, the table's `selectionController` and `context` |
| `field.before` | `RowFieldSlotProps` | UI injected before an individual form field. Handed the field's `propertyKey` and `property`, and the record's `path` and `id` (absent while it is new) |
| `field.after` | `RowFieldSlotProps` | UI injected after an individual form field |

#### Global / Shell

| Slot | Props Type | Description |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Cross-collection search, in the app bar beside the breadcrumbs |
| `shell.toolbar` | `ShellToolbarProps` | Top-level actions, at the end of the app bar |

:::note
For a widget on the home page, use `home.children.start`, `home.children.end`,
`home.cards` or `home.card.widget` — those are the home page's four positions.
There is no `dashboard.widget`: it took only the context, so it named no
position on a page that already had four.

For filter UI beside a table, use `collection.toolbar` or
`collection.widgets`. There is no `collection.filter-panel`: the admin has no
filter sidebar for it to render into.
:::

#### Kanban

| Slot | Props Type | Description |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | Kanban board setup UI |
| `kanban.add-column` | `KanbanAddColumnProps` | "Add column" in kanban view |

## Part slots

<span class="since-badge" data-since="0.43">Since 0.43</span>

A part slot holds one built-in part. Every contribution to it is handed the
part's props and, as `OriginalComponent`, what it stands in for: render it to
keep the part inside yours, leave it out to replace the part. Contributions
chain by `order`, the app's first and a table's on top. What each is handed is
`SlotComponentProps<"row.form">`, below. See
[Replacing Built-in Parts](/docs/frontend/component-overrides).

| Slot | The part |
|------|----------|
| `shell.app-bar` | The header bar at the top of the page |
| `shell.drawer` | The sidebar navigation drawer |
| `navigation.item` | One link in the drawer |
| `navigation.group` | A group header in the drawer |
| `home.page` | The content-mode home page |
| `home.collection-card` | One collection's card on the home page |
| `studio.home` | Studio's landing page |
| `auth.login` | The sign-in screen |
| `collection.view` | The entire collection page |
| `collection.table` | The spreadsheet view |
| `collection.card` | One card of the card view |
| `collection.empty-state` | What a collection shows when it has no rows, or none match |
| `collection.action-bar` | The toolbar's buttons |
| `collection.filter-field` | One column's filter input |
| `row.form` | A row's form |
| `form.action-bar` | The form's save and cancel bar |
| `row.detail` | A row's read-only view |
| `row.side-panel` | The side panel a row opens in |
| `row.preview` | A reference's preview chip |
| `row.missing-reference` | What a reference to a missing row shows |

## Slot Props Reference

What a slot hands your component is `SlotComponentProps<"name">`, exported
from `@corabase/cms`: the slot's props, and `OriginalComponent` for a part
slot. The props types are exported under their own names too:

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Each props type provides access to the context relevant to the slot's location — collection metadata, entity data, navigation state, and more. Refer to the individual type definitions for full property details.

## Related

- [Replacing Built-in Parts](/docs/frontend/component-overrides/) — the part slots, in depth
- [Extending Corabase](/docs/frontend/extending/) — the rest of the extension surface
- [Plugins](/docs/plugins/) — shipping slot content as a plugin
