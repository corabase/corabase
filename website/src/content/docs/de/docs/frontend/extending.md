---
sourceHash: eaeb9ac882681eff
title: Corabase erweitern
sidebar_label: Corabase erweitern
description: Ein Entscheidungsleitfaden zur Auswahl des richtigen Erweiterungsmechanismus – Plugins, Slots, Part-Slots, Entity Views, Aktionen und mehr.
---

## Übersicht

Corabase bietet rund ein Dutzend Erweiterungsmechanismen – Plugins, Slots, Entity Views, Aktionen, benutzerdefinierte Felder und mehr. Jeder zielt auf einen anderen Scope ab (anwendungsweit, pro Collection, pro Entity, pro Property) und auf einen anderen Teil der Benutzeroberfläche.

Dieser Leitfaden hilft Ihnen, den richtigen Mechanismus für Ihren Anwendungsfall auszuwählen, und verlinkt anschließend auf die jeweilige detaillierte Referenz.

:::tip[Beim Modell beginnen, nicht bei der Liste]
Hinter jedem der folgenden Mechanismen steckt im Grunde dasselbe: eine React-Komponente, die an einer bestimmten Stelle platziert wird. [Customizing the Admin](/docs/frontend/customizing) erklärt dieses Modell auf einer einzigen Seite – Bausteine, Hooks, Platzierungsorte – mit erprobten Rezepten für ein Einstellungen-Singleton, benutzerspezifische Einstellungen, eine Bulk-Aktion, eine Kalenderansicht, ein Dashboard und einen benutzerdefinierten Login-Bildschirm. Lesen Sie dies zuerst; kommen Sie hierher zurück, um den Ort auszuwählen.
:::

Alles hier bezieht sich auf das **Admin-Panel**. Für den Server – das Einschränken von Lesezugriffen, das Hinzufügen einer Route, das Einbetten des Treibers in Ihren eigenen Prozess, `cora eject` – siehe [Corabase doesn't do X](/docs/backend/extending), eine entsprechende Tabelle für das Backend.

## Entscheidungstabelle

| Ich möchte… | Mechanismus | Scope | Referenz |
|---|---|---|---|
| Die App-Leiste ersetzen | `shell.app-bar`-Slot | App | [Integrierte Teile ersetzen](/docs/frontend/component-overrides) |
| Die Login-Seite ersetzen | `auth.login`-Slot | App | [Integrierte Teile ersetzen](/docs/frontend/component-overrides) |
| Die Startseite ersetzen | `home.page`-Slot | App | [Integrierte Teile ersetzen](/docs/frontend/component-overrides) |
| Das Aussehen des Formulars einer Tabelle komplett ändern | `formView` in `customizeTable` | Tabelle | [unten](#formview) |
| Einen Teil innerhalb der Collection einer Tabelle austauschen | `slots` in `customizeTable` (`row.form`, `collection.card`, …) | Tabelle | [Integrierte Teile ersetzen](/docs/frontend/component-overrides#for-one-table) |
| Einen Teil innerhalb jeder Collection austauschen | `slots` auf `<Corabase>` (`row.form`, `collection.card`, …) | App | [Integrierte Teile ersetzen](/docs/frontend/component-overrides) |
| Eine Schaltfläche zur Collection-Toolbar hinzufügen | `Actions` in `customizeTable` | Tabelle | [Entity Actions](/docs/frontend/entity-actions#collection-actions) |
| UI an einem Collection-Toolbar-Slot einbinden | `collection.actions`-Slot | App/Plugin | [Slots](/docs/frontend/slots) |
| Einer Tabelle eine berechnete Spalte hinzufügen | `additionalFields` in `customizeTable` | Tabelle | [Additional Columns](/docs/frontend/additional-columns) |
| Das Steuerelement eines einzelnen Feldes ersetzen | `Field` in `customizeTable` | Feld | [Custom Fields](/docs/frontend/custom-fields) |
| Einen wiederverwendbaren Feldtyp registrieren | `propertyConfigs` | App | [Custom Fields](/docs/frontend/custom-fields#a-reusable-field-type) |
| Einen Entity-Tab hinzufügen | `rowViews` in `customizeTable` | Entity | [Entity Views](/docs/frontend/entity-views) |
| Die Zeilen einer Tabelle auf andere Weise rendern | `customViews` in `customizeTable` | Tabelle | [unten](#benutzerdefinierte-ansichtsmodi-custom-view-modes) |
| Eine Zeilen-/Kontextaktion oder einen Entity-Button hinzufügen | `rowActions` in `customizeTable` | Entity | [Entity Actions](/docs/frontend/entity-actions) |
| Eine Kennzahl auf der Startseitenkarte einer Collection platzieren | `home.card.widget`-Slot | App/Plugin | [Slots](/docs/frontend/slots) |
| UI an einer bestimmten Stelle der UI-Shell (Chrome) einbinden | `slots` | App/Plugin | [Slots](/docs/frontend/slots) |
| Mehrere Erweiterungen als eine installierbare Einheit bereitstellen | `plugins` | App | [Plugins](/docs/plugins) |
| Das gerade erstellte Element stylen | `@corabase/ui` + Theme-Tokens | Beliebig | [Styling Custom UI](/docs/frontend/styling) |

:::tip[Egal was Sie wählen, bauen Sie es mit dem Kit]
Jeder der folgenden Mechanismen übergibt Ihnen eine React-Komponente und macht keine Vorgaben darüber, womit sie gefüllt werden soll. Verwenden Sie `@corabase/ui`-Komponenten und die Farb-Tokens des Themes anstelle von selbst geschriebenem CSS – eine benutzerdefinierte Ansicht ist immer noch eine Admin-Ansicht, und eine fest verdrahtete Farbe ist in einem der beiden Themes unsichtbar. Siehe [Styling Custom UI](/docs/frontend/styling).
:::

## Mechanismen im Detail

### Plugins

**Scope:** App.

Ein Plugin bündelt injizierte oder modifizierte Collections, Ansichten, Slot-Beiträge (einschließlich Part-Slots), Field-Wrapper, Provider, Hooks und Lifecycle-Callbacks in einer einzigen installierbaren Einheit. Entity Views, Entity Actions und `propertyConfigs` sind keine Plugin-Felder: Sie gehören zu `<Corabase>` oder in das `customizeTable` einer Tabelle.

→ [Plugin-Referenz](/docs/plugins)

### Slots

**Scope:** App (wird pro Slot bereitgestellt).

Slots sind die Stellen in der CMS-Shell (Chrome), an denen eine Komponente platziert wird. Sie registrieren eine React-Komponente für einen bestimmten Slot-Namen, und sie wird an dieser Stelle gerendert und erhält die Props, die der Name dieses Slots typisiert. 26 davon ergänzen einen Teil – die Startseite, die Navigation, Collection-Ansichten, Formulare, Zeilen, Formularfelder und die App-Leiste –, und 20 weitere sind Part-Slots, die jeweils einen integrierten Teil enthalten (siehe unten). Jeder einzelne davon wird gerendert.

→ [Slots-Referenz](/docs/frontend/slots)

### Part-Slots

<span class="since-badge" data-since="0.43">Seit 0.43</span>

**Scope:** App-weit oder eine einzelne Tabelle für die Teile, die innerhalb einer Collection dargestellt werden.

Ein Part-Slot enthält einen integrierten Teil. Ihre Komponente tritt an dessen Stelle und erhält die Props des Teils sowie `OriginalComponent`: Rendern Sie sie, um den Teil zu umschließen, oder lassen Sie sie weg, um ihn zu ersetzen.

20 Part-Slots auf zwei Ebenen:

**Einmal für die App dargestellt (8):**
- `shell.app-bar`
- `shell.drawer`
- `navigation.item`
- `navigation.group`
- `home.page`
- `home.collection-card`
- `studio.home`
- `auth.login`

**Innerhalb einer Collection dargestellt (12):**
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

**Rangfolge:** Die `slots` einer Tabelle werden für denselben Slot auf die der App angewendet: Eine Tabellen-Komponente, die `OriginalComponent` weglässt, ersetzt beides, und eine, die sie rendert, umschließt die der App. Die app-weiten Part-Slots (`shell.*`, `navigation.*`, `home.*`, `studio.home`, `auth.login`) nehmen Komponenten nur aus `<Corabase slots>` und Plugins entgegen.

→ [Integrierte Teile ersetzen](/docs/frontend/component-overrides)

### Entity Views

**Scope:** Entity (fügt Tabs hinzu).

Benutzerdefinierte Ansichten, die als Tabs auf der Entity-Detailseite erscheinen. Sie werden pro Tabelle in `customizeTable` definiert oder einmalig auf `<Corabase rowViews>` (oder `<CorabaseCMS rowViews>`) registriert und über den `key` in den `rowViews` einer Tabelle referenziert.

→ [Entity Views](/docs/frontend/entity-views)

### Entity Actions

**Scope:** Entity.

Benutzerdefinierte Aktionsschaltflächen für einzelne Entities (veröffentlichen, archivieren, klonen usw.). Sie werden pro Tabelle in `customizeTable` definiert oder einmalig auf `<Corabase rowActions>` (oder `<CorabaseCMS rowActions>`) registriert und über den `key` in den `rowActions` einer Tabelle referenziert.

→ [Entity Actions](/docs/frontend/entity-actions)

### Collection `Actions`

**Scope:** Collection.

React-Komponenten auf Toolbar-Ebene, die `CollectionActionsProps` erhalten (ausgewählte Entities, Table Controller, Collection-Kontext). Sie werden in der Collection-Toolbar neben den integrierten Aktionen gerendert.

**Verhältnis zum `collection.actions`-Slot:** Beide ergänzen sich – `Actions`-Komponenten werden zuerst in der Toolbar gerendert, gefolgt von den Slot-Beiträgen aus `collection.actions`. Sie ersetzen einander nicht.

→ [Entity Actions — Collection Actions](/docs/frontend/entity-actions#collection-actions)

### Benutzerdefinierte Ansichtsmodi {#custom-view-modes}

**Scope:** Collection (fügt einen Ansichtsmodus hinzu).

Eine Karte, ein Kalender, eine Galerie, eine Zeitleiste – eine andere Darstellung *derselben Zeilen*, die im Ansichtsumschalter der Collection neben Liste, Tabelle, Karten und Board angeboten wird.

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

Oder registrieren Sie die Komponente einmalig und referenzieren Sie sie über ihren Schlüssel:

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

`Builder` empfängt den aktiven `tableController`, sodass die Ansicht die Filter der Collection, das Suchfeld, die Sortierung, die Paginierung, die Berechtigungsprüfungen und das Entity-Seitenpanel erbt – genau das ist der Grund, einen solchen zu deklarieren, anstatt eine `AppView` zu erstellen:

```tsx
function MapView({ tableController, onRowClick }: CollectionCustomViewParams) {
    return <MapCanvas
        markers={tableController.rows.map(row => row.location)}
        onMarkerClick={i => onRowClick?.(tableController.rows[i])}
    />;
}
```

Die Zeilen stammen vom Server und haben die von `useRows` zurückgegebene Struktur: Daten als ISO-Strings, ein `belongsTo` als Fremdschlüssel-Spalte und eine Relation, die die Ansicht geladen hat, verschachtelt unter ihrem Namen. Eine Zeile enthält nur dann eine `id`-Spalte, wenn ihre Tabelle eine besitzt; ihre ID steht daneben, `tableController.ids[i]` für `tableController.rows[i]`. `highlightedIds` sind die IDs der Zeilen, die die Ansicht als ausgewählt darstellt, und der `selectionController` arbeitet ebenfalls mit IDs und Zeilen:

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

Die Auswahl der Ansicht aktualisiert `?__view=`, übersteht ein Neuladen der Seite und bleibt pro Benutzer persistent. Es reicht aus, eine Ansicht zu deklarieren, um sie anzubieten – `enabledViews` muss nur gesetzt werden, wenn Sie *integrierte Ansichten entfernen* möchten. Bei einem einzelnen Eintrag wird der Umschalter ausgeblendet.

**Dies ist kein Weg, um eine Ansicht zu erstellen, die sich über mehrere Collections erstreckt.** Ein Ansichtsmodus ist eine andere Darstellung der Abfrage einer einzelnen Collection. Wenn Ihre Komponente `tableController` ignoriert und selbst vier Tabellen abfragt, sollte sie eine [`AppView`](/docs/frontend#custom-views) sein – die Symbolleiste darüber mit ihrem Suchfeld und ihrer Datensatzanzahl würde eine Abfrage beschreiben, die sie gar nicht rendert.

### `formView`

**Scope:** Collection.

Ersetzt das gesamte Standard-Entity-Formular durch eine benutzerdefinierte Komponente, festgelegt mit `formView: { Builder, includeActions }` in `customizeTable`; siehe [Replacing the form](/docs/frontend/form-layout/#replacing-the-form). `includeActions` (Standard `true`) behält „Speichern“ und „Verwerfen“ in der Leiste bei.

Verwenden Sie dies, wenn Sie ein komplett benutzerdefiniertes Layout für die Datensatzbearbeitung einer Tabelle benötigen. Für kleinere Anpassungen empfiehlt sich stattdessen der Part-Slot `row.form` in den `slots` der Tabelle.

Der Builder wird innerhalb des Formulars des Datensatzes gerendert und empfängt dessen aktiven `formContext`: Schreiben Sie mit `formContext.setFieldValue`, und „Speichern“ in der Leiste sichert den Datensatz. Wo der Datensatz nicht bearbeitet werden kann – in der schreibgeschützten Detailansicht oder bei einem Benutzer ohne Bearbeitungsberechtigung – ist `formContext.disabled` auf `true` gesetzt und Schreibversuche werfen einen Fehler. Setzen Sie `includeActions: false`, wenn Ihr Builder selbst über `formContext.submit()` speichert.

### `additionalFields`

**Scope:** Collection.

Berechnete Spalten, die in der Collection-Tabelle angezeigt werden. Sie entsprechen keinen gespeicherten Spalten, sondern werden zur Render-Zeit berechnet.

→ [Additional Columns](/docs/frontend/additional-columns)

### `propertyConfigs`

**Scope:** Property-Typ.

Wiederverwendbare Feldtypen, die einmalig auf `<Corabase propertyConfigs>` registriert und über die `propertyConfig` eines Feldes referenziert werden.

→ [Custom Fields](/docs/frontend/custom-fields)

## Nicht das Admin-Panel

Wenn das, was Sie ändern möchten, das Verhalten des Servers betrifft und nicht das, was das Panel anzeigt, sind Sie auf dieser Seite falsch. Für den Server gibt es eine eigene Abstufung:

| Ich möchte… | Stufe | Referenz |
|---|---|---|
| Einschränken, welche Zeilen ein Lesezugriff zurückgibt | `beforeQuery`-Hook | [Extending the server](/docs/backend/extending#2-table-hooks) |
| Einen Wert bei der Ausgabe maskieren | `afterRead`-Hook | [Table hooks](/docs/collections/callbacks) |
| Einen eigenen Endpunkt hinzufügen | Benutzerdefinierte Funktion | [Custom Functions](/docs/backend/custom-functions) |
| Dafür sorgen, dass die Suche Teilstrings findet *und* Akzente ignoriert | `search.mode: "hybrid"` | [Search](/docs/backend/search) |
| Die vollständige Kontrolle über den Serverprozess übernehmen | Benutzerdefinierter Server, dann `cora eject` | [Extending the server](/docs/backend/extending) |

→ [Corabase doesn't do X](/docs/backend/extending)

## Zusammenfassung der Rangfolge

- **Die `slots` einer Tabelle haben Vorrang vor denen der App** in einem Part-Slot innerhalb ihrer Collection. Eine Tabellen-Komponente, die `OriginalComponent` weglässt, ersetzt beides; eine, die sie rendert, umschließt die der App, sofern vorhanden. Siehe [Integrierte Teile ersetzen](/docs/frontend/component-overrides#when-the-app-and-a-table-both-fill-a-part-slot).
- **Collection `Actions` und der Slot `collection.actions` ergänzen sich additiv** – `Actions` werden zuerst gerendert, dann die Slot-Beiträge.
- **`rowActions` und `rowViews` auf App-Ebene fungieren als Registry, nicht als Standardwerte:** Eine Tabelle zeigt ein Element nur dann an, wenn dessen `key` in den eigenen `rowActions` / `rowViews` in `customizeTable` angegeben ist.
- **Plugins werden in der Reihenfolge des `plugins`-Arrays angewendet**, nicht nach `key`. Slot-Beiträge werden nach ihrer `order` gerendert (niedrigere Werte zuerst, standardmäßig 50), und bei Gleichstand bleibt die Reihenfolge erhalten. Field-Wrapper aus mehreren Plugins werden in dieser Reihenfolge zusammengesetzt, wobei der des ersten Plugins am weitesten innen liegt. Siehe [Plugins](/docs/plugins#field-wrappers-from-several-plugins).
