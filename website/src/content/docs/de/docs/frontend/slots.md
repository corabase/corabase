---
sourceHash: 2636345e59ab90d3
title: Slots
sidebar_label: Slots
description: Referenz für jeden Slot in Corabase – die benannten Stellen, an denen Ihre eigene Komponente platziert wird, neben einem integrierten Teil oder an dessen Stelle.
---

## Übersicht

Slots sind die benannten Stellen, an denen Sie Ihre eigene React-Komponente platzieren: ein einziger Weg, ein `{ slot, Component }`-Eintrag, für jede Stelle. Der Name jedes Slots typisiert die Props, die Ihrer Komponente übergeben werden. Corabase hat 46 davon: 26, die einen Teil ergänzen – die Startseite, die Navigation, Sammlungsansichten, Zeilenformulare, die App-Leiste und mehr –, und 20 [Part-Slots](#part-slots), die jeweils einen integrierten Teil enthalten, den Ihre Komponente ersetzt oder umschließt.

Jeder Slot in der folgenden Tabelle wird gerendert. Wenn Sie eine Komponente für einen Slot registrieren und nichts sehen, liegt der Fehler in Ihrer Komponente oder deren Props, nicht im Slot – `UNRENDERED_SLOTS` in `@corabase/cms-types` ist leer, und ein Test leitet diese Liste durch das Scannen nach Render-Stellen ab, sodass ein Slot hier nicht ohne eine solche deklariert werden kann.

## Verwendung

### Über das `<Corabase>`-Prop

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

### Über `customizeTable`, für eine Tabelle

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Ein Slot, der innerhalb einer Sammlung dargestellt wird (`collection.*`, `row.*`, `form.*`, `field.*`, `kanban.*`), nimmt auch Komponenten aus den `slots` einer einzelnen Tabelle entgegen, zusätzlich zu denen der App:

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### Über ein Plugin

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
`order` steuert die Render-Reihenfolge – niedrigere Werte werden zuerst gerendert. Der Standardwert ist `50`.
:::

## Verfügbare Slots

#### Startseite

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Aktionen im Header der Startseite |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Zusätzliche Karten auf der Startseite |
| `home.children.start` | `PluginGenericProps` | Inhalt am Anfang der Startseite |
| `home.children.end` | `PluginGenericProps` | Inhalt am Ende der Startseite |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Kompaktes Widget innerhalb einer Sammlungskarte auf der Startseite |
| `home.collection.actions` | `PluginHomePageActionsProps` | Aktionen auf Sammlungskarten der Startseite |

#### Navigation

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Unter dem Logo im Sidebar-Drawer |
| `navigation.footer` | `NavigationSlotProps` | Über dem Collapse-Umschalter am unteren Rand des Drawers |

#### Sammlungsansicht

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | Toolbar-Aktionen am Ende (nach den Sammlungs-`Actions`) |
| `collection.actions.start` | `CollectionActionsProps` | Toolbar-Aktionen am Anfang (neben den Filtern) |
| `collection.header.action` | `CollectionHeaderActionProps` | Aktionsschaltflächen in Spaltenüberschriften |
| `collection.add-column` | `CollectionAddColumnProps` | „Spalte hinzufügen“-Bereich im Tabellen-Header |
| `collection.error` | `CollectionErrorProps` | Fehlerstatusanzeige für eine Sammlung |
| `collection.toolbar` | `CollectionToolbarProps` | Zusätzliche Widgets innerhalb der Sammlungs-Toolbar-Zeile |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widgets oberhalb der Sammlungstabelle |

Wenn einem Sammlungs-Slot der `tableController` oder `selectionController` der Ansicht übergeben wird, übermitteln diese Zeilen so, wie der Server sie sendet: `tableController.rows` (mit ihren IDs an denselben Positionen in `tableController.ids`, `loading`, `error` sowie Filter, Suche und Sortierung der Toolbar) und eine Auswahl nach ID – `selection` ist `{ type: "rows", ids, rows }` oder `{ type: "query", query, excludedIds, count }`, und `isSelected(id)` fragt eine einzelne Zeile ab.

#### Entität / Formular

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Aktionen in der Aktionsleiste des Entitätsformulars. Übergibt die `id` des Datensatzes (fehlt, solange er neu ist), `path`, `status`, `collection` und `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Aktionen oberhalb der Formular-Aktionsleiste |
| `form.before` | `PluginFormActionProps` | Inhalt vor dem Formulartitel/der Feldliste |
| `form.after` | `PluginFormActionProps` | Inhalt nach der Formularfeldliste |
| `row.actions` | `RowActionsSlotProps` | Zeilenbasierte Aktionen in Sammlungstabellen, neben den integrierten Zeilentools. Übergibt die Zeile, wie der Server sie sendet (`row`), deren `id`, `path`, `collection`, den `selectionController` der Tabelle und `context` |
| `field.before` | `RowFieldSlotProps` | Vor einem einzelnen Formularfeld eingefügte UI. Übergibt `propertyKey` und `property` des Felds sowie `path` und `id` des Datensatzes (fehlt, solange er neu ist) |
| `field.after` | `RowFieldSlotProps` | Nach einem einzelnen Formularfeld eingefügte UI |

#### Global / Shell

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Sammlungsübergreifende Suche in der App-Leiste neben den Breadcrumbs |
| `shell.toolbar` | `ShellToolbarProps` | Aktionen auf oberster Ebene am Ende der App-Leiste |

:::note
Verwenden Sie für ein Widget auf der Startseite `home.children.start`, `home.children.end`, `home.cards` oder `home.card.widget` – dies sind die vier Positionen der Startseite. Es gibt kein `dashboard.widget`: Es akzeptierte nur den Kontext und definierte somit keine Position auf einer Seite, die bereits vier Positionen hatte.

Verwenden Sie für Filter-UI neben einer Tabelle `collection.toolbar` oder `collection.widgets`. Es gibt kein `collection.filter-panel`: Der Admin-Bereich verfügt über keine Filter-Sidebar, in die es gerendert werden könnte.
:::

#### Kanban

| Slot | Props-Typ | Beschreibung |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | Setup-UI für das Kanban-Board |
| `kanban.add-column` | `KanbanAddColumnProps` | „Spalte hinzufügen“ in der Kanban-Ansicht |

## Part-Slots

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Ein Part-Slot enthält einen integrierten Teil. Jedem Beitrag dazu werden die Props des Teils übergeben und, als `OriginalComponent`, das, an dessen Stelle er tritt: Rendern Sie es, um den Teil innerhalb Ihrer Komponente zu behalten, oder lassen Sie es weg, um den Teil zu ersetzen. Beiträge werden nach `order` verkettet, zuerst die der App und darüber die einer Tabelle. Was jedem übergeben wird, ist `SlotComponentProps<"row.form">`, siehe unten. Siehe [Integrierte Teile ersetzen](/docs/frontend/component-overrides).

| Slot | Der Teil |
|------|----------|
| `shell.app-bar` | Die Kopfzeile am oberen Rand der Seite |
| `shell.drawer` | Der Navigations-Drawer in der Sidebar |
| `navigation.item` | Ein Link im Drawer |
| `navigation.group` | Ein Gruppen-Header im Drawer |
| `home.page` | Die Startseite im Content-Modus |
| `home.collection-card` | Die Karte einer Sammlung auf der Startseite |
| `studio.home` | Die Startseite von Studio |
| `auth.login` | Der Anmeldebildschirm |
| `collection.view` | Die gesamte Seite der Sammlung |
| `collection.table` | Die Tabellenansicht |
| `collection.card` | Eine Karte der Kartenansicht |
| `collection.empty-state` | Was eine Sammlung anzeigt, wenn sie keine Zeilen hat oder keine übereinstimmen |
| `collection.action-bar` | Die Schaltflächen der Toolbar |
| `collection.filter-field` | Das Filtereingabefeld einer Spalte |
| `row.form` | Das Formular einer Zeile |
| `form.action-bar` | Die Leiste mit Speichern und Abbrechen des Formulars |
| `row.detail` | Die schreibgeschützte Ansicht einer Zeile |
| `row.side-panel` | Das Seitenpanel, in dem eine Zeile geöffnet wird |
| `row.preview` | Der Vorschau-Chip einer Referenz |
| `row.missing-reference` | Was eine Referenz auf eine fehlende Zeile anzeigt |

## Referenz der Slot-Props

Was ein Slot Ihrer Komponente übergibt, ist `SlotComponentProps<"name">`, exportiert aus `@corabase/cms`: die Props des Slots und, bei einem Part-Slot, `OriginalComponent`. Die Props-Typen werden auch unter ihren eigenen Namen exportiert:

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Jeder Props-Typ bietet Zugriff auf den Kontext, der für die Position des Slots relevant ist – Sammlungsmetadaten, Entitätsdaten, Navigationsstatus und mehr. Die vollständigen Property-Details entnehmen Sie bitte den einzelnen Typdefinitionen.

## Verwandte Themen

- [Integrierte Teile ersetzen](/docs/frontend/component-overrides/) – die Part-Slots im Detail
- [Corabase erweitern](/docs/frontend/extending/) – der Rest der Erweiterungsoberfläche
- [Plugins](/docs/plugins/) – Bereitstellen von Slot-Inhalten als Plugin
