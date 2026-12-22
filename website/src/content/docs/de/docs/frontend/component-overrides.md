---
sourceHash: c09751b598f728a2
title: Integrierte Teile ersetzen
sidebar_label: Integrierte Teile ersetzen
description: Legen Sie Ihre eigene Komponente in einen Part-Slot, um einen integrierten Teil des Admins zu ersetzen oder zu umschließen – für die gesamte App oder für eine Tabelle.
---

## Übersicht

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Jeder Teil, den der Admin selbst darstellt – die App-Bar, der Drawer, die
Startseite, der Anmeldebildschirm, die Tabelle einer Collection, das Formular
einer Zeile –, sitzt in einem **Part-Slot**. Sie legen dort eine Komponente ab,
so wie in jeden anderen [Slot](/docs/frontend/slots/): mit einem
`{ slot, Component }`-Eintrag in einer `slots`-Liste. Der Name des Slots legt
den Typ dessen fest, was Ihre Komponente erhält.

Eine Komponente in einem Part-Slot tritt an die Stelle des Teils. Sie erhält die
Props des Teils und, als `OriginalComponent`, das, wofür sie einspringt:

- **Lassen Sie `OriginalComponent` weg**, und Ihre Komponente ersetzt den Teil.
- **Rendern Sie `OriginalComponent`**, und Ihre Komponente umschließt ihn: den
  integrierten Teil, mit Ihrem eigenen Layout oder Ihrer eigenen Logik darum.

Um nur das *Aussehen* des Admins zu ändern – Farben, Schriftarten, Ecken, Logo –
benötigen Sie keine Komponente: siehe [Theming & Branding](/docs/frontend/theming).

Ein Part-Slot nimmt Komponenten aus der gesamten App entgegen (`<Corabase slots>`
oder die `slots` eines Plugins) und, für die Teile, die innerhalb einer
Collection dargestellt werden, aus einer einzelnen Tabelle (`slots` in deren
`customizeTable`).

---

## Für die gesamte App

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Übergeben Sie die Einträge an den Root-`<Corabase>`-Provider, neben allen anderen Slots.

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

## Für eine Tabelle

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Um einen Teil nur für eine einzelne Tabelle zu ändern, legen Sie den Eintrag in
`slots` in deren `customizeTable` ab: den Empty State, die Cards oder das
Formular einer bestimmten Tabelle. Jedes `Component` ist die Komponente selbst,
importiert per Wert: die Datei wird ausschließlich im Browser ausgeführt.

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

Der Empty State erhält die Collection, die Angabe, ob sie wegen einer Suche oder
eines Filters leer ist, und `OriginalComponent`:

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

Ein String-Pfad oder ein Lazy `() => import(…)` Thunk in `Component` wirft beim
Laden des Moduls einen Fehler mit dem Hinweis, was stattdessen zu schreiben ist.

### Wenn die App und eine Tabelle denselben Part-Slot füllen

Die Einträge lassen sich kombinieren. Die der App (`<Corabase slots>` und die der
Plugins, nach `order`) werden zuerst auf den integrierten Teil angewendet, die der
Tabelle darüber auf das Ergebnis:

| App | Tabelle | Was innerhalb dieser Tabelle gerendert wird |
|---|---|---|
| beliebig | keine | was überall sonst gerendert wird: die Komponente der App oder der integrierte Teil |
| keine | rendert `OriginalComponent` | die Komponente der Tabelle um den integrierten Teil |
| beliebig | rendert `OriginalComponent` | die Komponente der Tabelle um die der App, die sie als `OriginalComponent` erhält |
| beliebig | lässt sie weg | die Komponente der Tabelle allein; sie ersetzt beide |

Eine Tabelle kann also etwas um einen Teil herum hinzufügen, den Ihre App bereits
anpasst, ohne diese Anpassung zu verlieren. Um die Version der App für eine
Tabelle zu verwerfen, lassen Sie `OriginalComponent` weg.

---

## Die Part-Slots

### Einmal für die App dargestellt

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Diese gehören in `<Corabase slots>` oder in die `slots` eines Plugins.

| Slot | Der Teil |
|---|---|
| `shell.app-bar` | Die Kopfzeile am oberen Rand der Seite |
| `shell.drawer` | Die einklappbare Hauptnavigationsleiste (Sidebar-Drawer) |
| `navigation.item` | Ein Link innerhalb der Sidebar |
| `navigation.group` | Ein einklappbarer Navigationsgruppen-Header in der Sidebar |
| `home.page` | Die Startseite im Content-Modus |
| `home.collection-card` | Die Karte einer Collection auf der Startseite |
| `studio.home` | Die Startseite von Studio |
| `auth.login` | Der Bildschirm, der angezeigt wird, wenn eine Anmeldung nötig ist |

### Innerhalb einer Collection dargestellt

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Diese gehören in `<Corabase slots>` (jede Tabelle) oder in die eigenen `slots` einer Tabelle.

| Slot | Der Teil |
|---|---|
| `collection.view` | Die gesamte Seite der Collection |
| `collection.table` | Die Tabellenansicht |
| `collection.card` | Eine Karte der Kartenansicht |
| `collection.empty-state` | Was eine Collection anzeigt, wenn sie keine Zeilen hat |
| `collection.action-bar` | Die Toolbar-Schaltflächen über der Tabelle oder den Karten |
| `collection.filter-field` | Das Filtereingabefeld einer Spalte |
| `row.form` | Das Formular einer Zeile, um sie zu erstellen oder zu bearbeiten |
| `form.action-bar` | Die Leiste mit Speichern und Abbrechen des Formulars |
| `row.detail` | Die schreibgeschützte Ansicht einer Zeile |
| `row.side-panel` | Das Seitenpanel, das das Formular oder die Detailansicht einer Zeile enthält |
| `row.preview` | Der Vorschau-Chip einer Referenz |
| `row.missing-reference` | Was eine Referenz auf eine fehlende Zeile anzeigt |

Ihre Komponente erhält, was dem integrierten Teil übergeben wurde, typisiert
durch den Slot: `SlotComponentProps<"row.form">` aus `@corabase/cms` sind die
Props und `OriginalComponent`, und `SlotRegistry["row.form"]` die Props allein.
Die meisten davon werden auch unter eigenem Namen exportiert –
`CollectionEmptyStateProps`, `FilterFieldBindingProps`, `RowFormBindingProps`,
`RowFormActionsProps`, `CollectionTableBindingProps`, `DetailViewBindingProps`,
`DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`,
`NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) und
`LoginViewProps` (`@corabase/app`).

### Was eine `collection.view`-Komponente berücksichtigen muss

`collection.view` ist das, was ein `CollectionPanel` darstellt. Daher erreichen die Props des Panels
Ihre Komponente als `CollectionViewBindingProps` (`@corabase/cms`), über die
eigenen Props der Collection gelegt. Ein Ersatz, der diese ignoriert, bricht jede Seite, die
die Collection einbettet. Berücksichtigen Sie mindestens folgende:

| Prop | Was der Aufrufer erwartet |
|---|---|
| `collectionOverrides` | Was der Aufrufer an der Collection ändert (ein fester Filter, eine Sortierung, der Ansichtsmodus), angewendet über der registrierten Collection |
| `fields` | Nur diese Eigenschaften, in dieser Reihenfolge: die Spalten und woraus Zeilen und Karten der Liste befüllt werden |
| `highlightedIds` | Die IDs der Zeilen, die als ausgewählt dargestellt werden; `[]` für keine |
| `onRowClick` | Wird mit der angeklickten Zeile (wie vom Server gesendet) und deren ID aufgerufen, anstatt sie zu öffnen. Das panel-eigene `onRowClick` |

Das Panel übergibt auch `viewMode` (der Modus, in dem geöffnet werden soll), `toolbar` (die Toolbar,
die gezeichnet werden soll, `null` für keine) und `title` (`false`, um keinen Titel anzuzeigen), sofern dessen
Aufrufer diese festgelegt hat. Der integrierte Teil verarbeitet alle davon; eine
Komponente, die `OriginalComponent` rendert, anstatt den Teil zu ersetzen, kann
sie direkt durchreichen.

Um mit dem integrierten Teil zu beginnen, anstatt bei Null anzufangen, kopieren Sie dessen Quellcode in
Ihr Projekt und legen Sie die Kopie in den Slot: Jeder Teil außer `collection.view`,
`row.detail`, `studio.home` und dem Drag-and-Drop der Startseite kompiliert mit
Paket-Imports. Siehe
[Kopieren eines integrierten Teils](/docs/frontend/customizing#copying-a-built-in-part).

## Verwandte Themen

- [Slots](/docs/frontend/slots/) — Jeder Slot, sowohl die, die etwas zu einem Teil hinzufügen, als auch diese
- [Theming & Branding](/docs/frontend/theming/) — Den Admin mit Design-Tokens statt Komponenten umgestalten
- [Corabase erweitern](/docs/frontend/extending/) — Die Erweiterungspunkte, die keine eigene Komponente erfordern
- [Benutzerdefinierte Felder](/docs/frontend/custom-fields/) — Den Editor für eine einzelne Eigenschaft anstelle eines Teils ersetzen
