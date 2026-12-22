---
title: Extending Corabase
sidebar_label: Extending Corabase
description: A decision guide for choosing the right extension mechanism — plugins, slots, part slots, entity views, actions, and more.
---

## Overview

Corabase offers roughly a dozen extension mechanisms — plugins, slots, entity views, actions, custom fields, and more. Each one targets a different scope (app-wide, per-collection, per-entity, per-property) and a different part of the UI.

This guide helps you pick the right mechanism for your use case, then links to the detailed reference for each.

:::tip[Start with the model, not the list]
Every mechanism below is the same thing underneath: a React component put in a place. [Customizing the Admin](/docs/frontend/customizing) explains that model in one page — building blocks, hooks, places — with tested recipes for a settings singleton, per-user settings, a bulk action, a calendar view, a dashboard and a custom login screen. Read it first; come back here to pick the place.
:::

Everything here is the **admin panel**. For the server — narrowing a read,
adding a route, embedding the driver in your own process, `cora eject` — see
[Corabase doesn't do X](/docs/backend/extending), which is the same kind of table
for the backend.

## Decision Table

| I want to… | Mechanism | Scope | Reference |
|---|---|---|---|
| Replace the app bar | `shell.app-bar` slot | app | [Replacing Built-in Parts](/docs/frontend/component-overrides) |
| Replace the login page | `auth.login` slot | app | [Replacing Built-in Parts](/docs/frontend/component-overrides) |
| Replace the home page | `home.page` slot | app | [Replacing Built-in Parts](/docs/frontend/component-overrides) |
| Change how one table's form looks entirely | `formView` in `customizeTable` | table | [below](#formview) |
| Swap one part inside one table's collection | `slots` in `customizeTable` (`row.form`, `collection.card`, …) | table | [Replacing Built-in Parts](/docs/frontend/component-overrides#for-one-table) |
| Swap one part inside every collection | `slots` on `<Corabase>` (`row.form`, `collection.card`, …) | app | [Replacing Built-in Parts](/docs/frontend/component-overrides) |
| Add a button to the collection toolbar | `Actions` in `customizeTable` | table | [Entity Actions](/docs/frontend/entity-actions#collection-actions) |
| Inject UI at a collection toolbar slot | `collection.actions` slot | app/plugin | [Slots](/docs/frontend/slots) |
| Add a computed column to a table | `additionalFields` in `customizeTable` | table | [Additional Columns](/docs/frontend/additional-columns) |
| Replace one field's control | `Field` in `customizeTable` | field | [Custom Fields](/docs/frontend/custom-fields) |
| Register a reusable field type | `propertyConfigs` | app | [Custom Fields](/docs/frontend/custom-fields#a-reusable-field-type) |
| Add an entity tab | `rowViews` in `customizeTable` | entity | [Entity Views](/docs/frontend/entity-views) |
| Render one table's rows a different way | `customViews` in `customizeTable` | table | [below](#custom-view-modes) |
| Add a row/context action or entity button | `rowActions` in `customizeTable` | entity | [Entity Actions](/docs/frontend/entity-actions) |
| Put a figure on a collection's home-page card | `home.card.widget` slot | app/plugin | [Slots](/docs/frontend/slots) |
| Inject UI at a specific chrome location | `slots` | app/plugin | [Slots](/docs/frontend/slots) |
| Ship several extensions as one installable unit | `plugins` | app | [Plugins](/docs/plugins) |
| Style the thing I just built | `@corabase/ui` + theme tokens | any | [Styling Custom UI](/docs/frontend/styling) |

:::tip[Whatever you pick, build it from the kit]
Every mechanism below hands you a React component and says nothing about what to
fill it with. Use `@corabase/ui` components and the theme's colour tokens rather
than hand-written CSS — a custom view is still an admin view, and a hardcoded
colour is invisible in one of the two themes. See
[Styling Custom UI](/docs/frontend/styling).
:::

## Mechanisms in Detail

### Plugins

**Scope:** app.

A plugin bundles injected or modified collections, views, slot contributions (part slots included), field wrappers, providers, hooks, and lifecycle callbacks into a single installable unit. Entity views, entity actions and `propertyConfigs` are not plugin fields: they go on `<Corabase>` or in a table's `customizeTable`.

→ [Plugins reference](/docs/plugins)

### Slots

**Scope:** app (contributed per-slot).

Slots are the places in the CMS chrome where a component goes. You register a React component targeting a slot name, and it renders at that location, handed the props that slot's name types. 26 of them add to a part — the home page, navigation, collection views, forms, rows, form fields and the app bar — and 20 more are part slots, which hold one built-in part (below). Every one of them is rendered.

→ [Slots reference](/docs/frontend/slots)

### Part slots

<span class="since-badge" data-since="0.43">Since 0.43</span>

**Scope:** app-wide, or one table for the parts drawn inside a collection.

A part slot holds one built-in part. Your component stands in for it and is handed the part's props and `OriginalComponent`: render it to wrap the part, leave it out to replace it.

20 part slots in two tiers:

**Drawn once for the app (8):**
- `shell.app-bar`
- `shell.drawer`
- `navigation.item`
- `navigation.group`
- `home.page`
- `home.collection-card`
- `studio.home`
- `auth.login`

**Drawn inside a collection (12):**
- `collection.view`
- `collection.table`
- `collection.card`
- `collection.empty-state`
- `collection.action-bar`
- `collection.filter-field`
- `row.form`
- `form.action-bar`
- `row.detail`
- `row.side-panel`
- `row.preview`
- `row.missing-reference`

**Precedence:** A table's `slots` apply on top of the app's for the same slot: a table component that leaves `OriginalComponent` out replaces both, and one that renders it wraps the app's. The app-wide part slots (`shell.*`, `navigation.*`, `home.*`, `studio.home`, `auth.login`) take components from `<Corabase slots>` and plugins only.

→ [Replacing Built-in Parts](/docs/frontend/component-overrides)

### Entity Views

**Scope:** entity (adds tabs).

Custom views that appear as tabs in the entity detail page. Defined per table in `customizeTable`, or registered once on `<Corabase rowViews>` (or `<CorabaseCMS rowViews>`) and named by `key` in a table's `rowViews`.

→ [Entity Views](/docs/frontend/entity-views)

### Entity Actions

**Scope:** entity.

Custom action buttons on individual entities (publish, archive, clone, etc.). Defined per table in `customizeTable`, or registered once on `<Corabase rowActions>` (or `<CorabaseCMS rowActions>`) and named by `key` in a table's `rowActions`.

→ [Entity Actions](/docs/frontend/entity-actions)

### Collection `Actions`

**Scope:** collection.

Toolbar-level React components that receive `CollectionActionsProps` (selected entities, table controller, collection context). Rendered in the collection toolbar alongside built-in actions.

**Relationship with `collection.actions` slot:** Both are additive — `Actions` components render first in the toolbar, then slot contributions from `collection.actions`. They do not replace each other.

→ [Entity Actions — Collection Actions](/docs/frontend/entity-actions#collection-actions)

### Custom view modes

**Scope:** collection (adds a view mode).

A map, a calendar, a gallery, a timeline — another rendering of *the same rows*,
offered in the collection's view switcher beside List, Table, Cards and Board.

```tsx
// frontend/src/cms/tasks.tsx
import { customizeTable } from "@corabase/cms";
import type { tasks } from "../../../backend/schema/tasks";
import { MapView } from "../components/MapView";

export const tasksCms = customizeTable<typeof tasks>("tasks", {
    customViews: [
        { key: "map", name: "Map", icon: "Map", Builder: MapView },
    ],
    enabledViews: ["table", "map"],
    defaultViewMode: "map",
});
```

Or register the component once and name it by key:

```tsx
<CorabaseCMS
    tableCustomizations={tableCustomizations}
    collectionViews={[{ key: "map", name: "Map", icon: "Map", Builder: MapView }]}
/>
```

```tsx
import { customizeTable } from "@corabase/cms";
import type { tasks } from "../../../backend/schema/tasks";

export const tasksCms = customizeTable<typeof tasks>("tasks", {
    customViews: ["map"],
});
```

`Builder` receives the live `tableController`, so the view inherits the
collection's filters, the search box, sorting, pagination, permission checks
and the entity side panel — that is the whole reason to declare one instead of
building an `AppView`:

```tsx
function MapView({ tableController, onRowClick }: CollectionCustomViewParams) {
    return <MapCanvas
        markers={tableController.rows.map(row => row.location)}
        onMarkerClick={i => onRowClick?.(tableController.rows[i])}
    />;
}
```

The rows are the server's, the shape `useRows` returns: dates as ISO strings,
a belongsTo as its foreign-key column, and a relation the view loaded nested
under its name. A row has an `id` column only where its table does; its id is
beside it, `tableController.ids[i]` for `tableController.rows[i]`.
`highlightedIds` are the ids of the rows the view draws as selected, and
`selectionController` speaks ids and rows too:

```tsx
import type { CollectionCustomViewParams } from "@corabase/cms";
import { Card, Typography } from "@corabase/ui";

function CardsView({ tableController, highlightedIds, onRowClick }: CollectionCustomViewParams) {
    return <div className="grid grid-cols-3 gap-4 p-4">
        {tableController.rows.map((row, i) => {
            const id = tableController.ids[i];
            return <Card key={id}
                className={highlightedIds?.includes(id) ? "p-4 ring-2 ring-primary" : "p-4"}
                onClick={() => onRowClick?.(row)}>
                <Typography variant="subtitle2">{String(row.title ?? id)}</Typography>
            </Card>;
        })}
    </div>;
}
```

Choosing the view updates `?__view=`, survives a reload, and persists per user.
Declaring one is enough to offer it — `enabledViews` only needs setting when you
want to *take built-ins away*. With a single entry the switcher is hidden.

**This is not a way to build a view spanning several collections.** A view mode
is another rendering of one collection's query. If your component ignores
`tableController` and fetches four tables of its own, it wants to be an
[`AppView`](/docs/frontend#custom-views) — the toolbar above it, with its search
box and its record count, would be describing a query it does not render.

### `formView`

**Scope:** collection.

Replaces the entire default entity form with a custom component, set with
`formView: { Builder, includeActions }` in `customizeTable`; see
[Replacing the form](/docs/frontend/form-layout/#replacing-the-form).
`includeActions` (default `true`) keeps Save and Discard in the bar.

Use when you need a completely custom layout for one table's record editing.
For smaller tweaks, prefer the `row.form` part slot in the table's `slots` instead.

The Builder is rendered inside the record's form and receives its live `formContext`: write with `formContext.setFieldValue`, and the bar's Save stores the record. Where the record cannot be edited — the read-only detail view, or a user without edit permission — `formContext.disabled` is `true` and writes throw. Set `includeActions: false` if your Builder saves on its own through `formContext.submit()`.

### `additionalFields`

**Scope:** collection.

Computed columns displayed in the collection table. They don't correspond to stored columns: they're calculated at render time.

→ [Additional Columns](/docs/frontend/additional-columns)

### `propertyConfigs`

**Scope:** property type.

Reusable field types, registered once on `<Corabase propertyConfigs>` and named by a field's `propertyConfig`.

→ [Custom Fields](/docs/frontend/custom-fields)

## Not the admin panel

If the thing you want to change is what the server does rather than what the
panel shows, this is the wrong page. The server has its own ladder:

| I want to… | Rung | Reference |
|---|---|---|
| Narrow which rows a read returns | `beforeQuery` hook | [Extending the server](/docs/backend/extending#2-table-hooks) |
| Redact a value on the way out | `afterRead` hook | [Table hooks](/docs/collections/callbacks) |
| Add an endpoint of my own | custom function | [Custom Functions](/docs/backend/custom-functions) |
| Make search find substrings *and* fold accents | `search.mode: "hybrid"` | [Search](/docs/backend/search) |
| Own the server process | custom server, then `cora eject` | [Extending the server](/docs/backend/extending) |

→ [Corabase doesn't do X](/docs/backend/extending)

## Precedence Summary

- **A table's `slots` apply over the app's** in a part slot inside its collection. A table component that leaves `OriginalComponent` out replaces both; one that renders it wraps the app's, when there is one. See [Replacing Built-in Parts](/docs/frontend/component-overrides#when-the-app-and-a-table-both-fill-a-part-slot).
- **Collection `Actions` and `collection.actions` slot are additive** — `Actions` render first, then slot contributions.
- **App-level `rowActions` and `rowViews` are a registry, not defaults:** a table shows one only when its own `rowActions` / `rowViews` in `customizeTable` names its `key`.
- **Plugins apply in the order of the `plugins` array**, not by `key`. Slot contributions render by their `order` (lower first, 50 by default), and ties keep that order. Field wrappers from several plugins compose in that order, the first plugin's innermost. See [Plugins](/docs/plugins#field-wrappers-from-several-plugins).
