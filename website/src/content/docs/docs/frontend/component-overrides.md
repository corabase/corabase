---
title: Replacing Built-in Parts
sidebar_label: Replacing Built-in Parts
description: Put your own component in a part slot to replace or wrap a built-in part of the admin, for the whole app or for one table.
---

## Overview

<span class="since-badge" data-since="0.43">Since 0.43</span>

Every part the admin draws on its own — the app bar, the drawer, the home
page, the login screen, a collection's table, a row's form — sits in a
**part slot**. You put a component there the way you put one in any
[slot](/docs/frontend/slots/): a `{ slot, Component }` entry in a `slots`
list. The slot's name types what your component is handed.

A component in a part slot stands in for the part. It is handed the part's
props and, as `OriginalComponent`, what it stands in for:

- **Leave `OriginalComponent` out** and your component replaces the part.
- **Render `OriginalComponent`** and your component wraps it: the built-in
  part, with your own layout or logic around it.

To change only how the admin *looks* — colour, fonts, corners, logo — you do
not need a component: see [Theming & Branding](/docs/frontend/theming).

A part slot takes components from the whole app (`<Corabase slots>`, or a
plugin's `slots`) and, for the parts drawn inside a collection, from one table
(`slots` in its `customizeTable`).

---

## For the whole app

<span class="since-badge" data-since="0.43">Since 0.43</span>

Pass the entries to the root `<Corabase>` provider, beside any other slots.

```tsx
import { Corabase } from "@corabase/app";
import type { AnySlotContribution, SlotComponentProps } from "@corabase/cms";
import { MyAppBar } from "./components/MyAppBar";

// Wraps the login screen: the built-in form, with a header above it.
function BrandedLogin({ OriginalComponent, ...props }: SlotComponentProps<"auth.login">) {
    return (
        <div className="login-branding-container">
            <header className="branding-header">My Custom Brand</header>
            <OriginalComponent {...props} />
        </div>
    );
}

const slots: AnySlotContribution[] = [
    // Replaces the app bar: `MyAppBar` never renders `OriginalComponent`.
    { slot: "shell.app-bar", Component: MyAppBar },
    { slot: "auth.login", Component: BrandedLogin }
];

function App() {
    return (
        <Corabase client={corabaseClient} slots={slots}>
            {/* your app */}
            …
        </Corabase>
    );
}
```

---

## For one table

<span class="since-badge" data-since="0.43">Since 0.43</span>

To change a part for one table only, put the entry in `slots` in its
`customizeTable`: the empty state, the cards or the form of a particular table.
Each `Component` is the component itself, imported by value: the file runs
only in the browser.

```tsx
// frontend/src/cms/products.tsx
import { customizeTable } from "@corabase/cms";
import type { products } from "../../../backend/schema/products";
import { ProductCustomForm } from "../components/ProductCustomForm";
import { ProductsEmptyState } from "../components/ProductsEmptyState";

export const productsCms = customizeTable<typeof products>("products", {
    slots: [
        // Replaces the product form.
        { slot: "row.form", Component: ProductCustomForm },
        // Wraps the empty state: it renders `OriginalComponent`.
        { slot: "collection.empty-state", Component: ProductsEmptyState }
    ]
});
```

The empty state is handed the collection, whether a search or a filter is
what left it empty, and `OriginalComponent`:

```tsx
// frontend/src/components/ProductsEmptyState.tsx
import type { SlotComponentProps } from "@corabase/cms";

export function ProductsEmptyState({ OriginalComponent, ...props }: SlotComponentProps<"collection.empty-state">) {
    return (
        <div className="empty-state-wrapper">
            <OriginalComponent {...props} />
            {!props.isFiltered && <a href="/docs/import">Import your first products</a>}
        </div>
    );
}
```

A string path or a lazy `() => import(…)` thunk in `Component` throws when the
module loads, with what to write instead.

### When the app and a table both fill a part slot

The entries compose. The app's (`<Corabase slots>` and the plugins', by
`order`) are applied to the built-in part first, and the table's on top of the
result:

| App | Table | What renders inside that table |
|---|---|---|
| any | none | what renders everywhere else: the app's component, or the built-in part |
| none | renders `OriginalComponent` | the table's component around the built-in part |
| any | renders `OriginalComponent` | the table's component around the app's, which it is handed as `OriginalComponent` |
| any | leaves it out | the table's component alone; it replaces both |

So a table can add something around a part your app already customises
without losing that customisation. To drop the app's version for one table,
leave `OriginalComponent` out.

---

## The part slots

### Drawn once for the app

<span class="since-badge" data-since="0.43">Since 0.43</span>

These go in `<Corabase slots>` or a plugin's `slots`.

| Slot | The part |
|---|---|
| `shell.app-bar` | The header bar at the top of the page |
| `shell.drawer` | The collapsible main sidebar navigation drawer |
| `navigation.item` | One link inside the sidebar |
| `navigation.group` | A collapsible navigation group header in the sidebar |
| `home.page` | The content-mode home page |
| `home.collection-card` | One collection's card on the home page |
| `studio.home` | Studio's landing page |
| `auth.login` | The screen shown when sign-in is needed |

### Drawn inside a collection

<span class="since-badge" data-since="0.43">Since 0.43</span>

These go in `<Corabase slots>` (every table) or in a table's own `slots`.

| Slot | The part |
|---|---|
| `collection.view` | The entire collection page |
| `collection.table` | The spreadsheet view |
| `collection.card` | One card of the card view |
| `collection.empty-state` | What a collection shows when it has no rows |
| `collection.action-bar` | The toolbar buttons above the table or cards |
| `collection.filter-field` | One column's filter input |
| `row.form` | A row's form, to create or edit it |
| `form.action-bar` | The form's save and cancel bar |
| `row.detail` | A row's read-only view |
| `row.side-panel` | The side panel holding a row's form or detail view |
| `row.preview` | A reference's preview chip |
| `row.missing-reference` | What a reference to a missing row shows |

Your component is handed what the built-in part was given, typed by the slot:
`SlotComponentProps<"row.form">` from `@corabase/cms` is the props and
`OriginalComponent`, and `SlotRegistry["row.form"]` the props alone. Most of
them are also exported under their own names — `CollectionEmptyStateProps`,
`FilterFieldBindingProps`, `RowFormBindingProps`, `RowFormActionsProps`,
`CollectionTableBindingProps`, `DetailViewBindingProps`,
`DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`,
`NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) and
`LoginViewProps` (`@corabase/app`).

### What a `collection.view` component must honour

`collection.view` is what a `CollectionPanel` draws, so the panel's props reach
your component as `CollectionViewBindingProps` (`@corabase/cms`), spread over the
collection's own. A replacement that ignores them breaks every page that embeds
the collection. Honour at least these:

| Prop | What the caller expects |
|---|---|
| `collectionOverrides` | What the caller changes about the collection (a fixed filter, a sort, the view mode), applied over the registered collection |
| `fields` | Only these properties, in this order: the columns, and what list rows and cards are filled from |
| `highlightedIds` | The ids of the rows drawn as selected; `[]` for none |
| `onRowClick` | Called with the clicked row, as the server sends it, and its id, instead of opening it. The panel's own `onRowClick` |

The panel also passes `viewMode` (the mode to open in), `toolbar` (the toolbar
to draw, `null` for none) and `title` (`false` to draw no title), where its
caller set them. The built-in part handles all of them; a component that
renders `OriginalComponent` rather than replacing it can pass them straight
through.

To start from the built-in part rather than from nothing, copy its source into
your project and put the copy in the slot: every part but `collection.view`,
`row.detail`, `studio.home` and the home page's drag-and-drop compiles with
package imports. See
[Copying a built-in part](/docs/frontend/customizing#copying-a-built-in-part).

## Related

- [Slots](/docs/frontend/slots/) — every slot, the ones that add to a part as well as these
- [Theming & Branding](/docs/frontend/theming/) — restyling the admin with tokens instead of components
- [Extending Corabase](/docs/frontend/extending/) — the extension points that need no component of their own
- [Custom Fields](/docs/frontend/custom-fields/) — replacing one property's editor rather than a part
