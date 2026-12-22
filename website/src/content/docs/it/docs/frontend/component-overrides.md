---
sourceHash: c09751b598f728a2
title: Sostituire le parti predefinite
sidebar_label: Sostituire le parti predefinite
description: Inserisci il tuo componente in uno slot di parte per sostituire o avvolgere una parte predefinita dell'admin, per l'intera app o per una sola tabella.
---

## Panoramica

<span class="since-badge" data-since="0.43">Da 0.43</span>

Ogni parte che l'admin disegna da sé — la barra dell'app, il drawer, la home
page, la schermata di accesso, la tabella di una collection, il form di una riga —
si trova in uno **slot di parte**. Vi inserisci un componente nello stesso modo in cui
lo inserisci in qualsiasi altro [slot](/docs/frontend/slots/): una voce `{ slot, Component }`
in un elenco `slots`. Il nome dello slot determina il tipo di ciò che il tuo componente riceve.

Un componente in uno slot di parte prende il posto della parte. Riceve le props della
parte e, come `OriginalComponent`, ciò di cui prende il posto:

- **Ometti `OriginalComponent`** e il tuo componente sostituisce la parte.
- **Renderizza `OriginalComponent`** e il tuo componente la avvolge (wrap): la parte
  predefinita, con il tuo layout o la tua logica attorno.

Per modificare solo l'*aspetto* dell'admin — colori, font, angoli, logo — non è
necessario un componente: consulta [Temi e personalizzazione del brand](/docs/frontend/theming).

Uno slot di parte accetta componenti dall'intera app (`<Corabase slots>`, o gli `slots`
di un plugin) e, per le parti disegnate all'interno di una collection, da una singola
tabella (`slots` nel relativo `customizeTable`).

---

## Per l'intera app

<span class="since-badge" data-since="0.43">Da 0.43</span>

Passa le voci al provider principale `<Corabase>`, accanto a eventuali altri slot.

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

## Per una sola tabella

<span class="since-badge" data-since="0.43">Da 0.43</span>

Per modificare una parte solo per una tabella, inserisci la voce in `slots` nel relativo
`customizeTable`: lo stato vuoto (empty state), le schede o il form di una tabella specifica.
Ciascun `Component` è il componente stesso, importato per valore: il file viene
eseguito solo nel browser.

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

Lo stato vuoto riceve la collection, l'indicazione se a lasciarla vuota è stata una
ricerca o un filtro, e `OriginalComponent`:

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

Un percorso stringa o un thunk lazy `() => import(…)` in `Component` genera un errore al
caricamento del modulo, indicando cosa scrivere invece.

### Quando l'app e una tabella riempiono lo stesso slot di parte

Le voci si compongono. Quelle dell'app (`<Corabase slots>` e quelle dei plugin, in base a
`order`) vengono applicate per prime alla parte predefinita, e quella della tabella viene
applicata al risultato:

| App | Tabella | Cosa viene renderizzato all'interno di quella tabella |
|---|---|---|
| qualsiasi | nessuno | ciò che viene renderizzato ovunque: il componente dell'app o la parte predefinita |
| nessuno | renderizza `OriginalComponent` | il componente della tabella attorno alla parte predefinita |
| qualsiasi | renderizza `OriginalComponent` | il componente della tabella attorno a quello dell'app, che riceve come `OriginalComponent` |
| qualsiasi | lo omette | solo il componente della tabella; sostituisce entrambi |

In questo modo, una tabella può aggiungere elementi attorno a una parte che l'app già
personalizza, senza perdere tale personalizzazione. Per eliminare la versione dell'app per
una singola tabella, ometti `OriginalComponent`.

---

## Gli slot di parte

### Disegnati una sola volta per l'app

<span class="since-badge" data-since="0.43">Da 0.43</span>

Questi vanno in `<Corabase slots>` o negli `slots` di un plugin.

| Slot | La parte |
|---|---|
| `shell.app-bar` | La barra di intestazione nella parte superiore della pagina |
| `shell.drawer` | Il drawer di navigazione principale comprimibile della barra laterale |
| `navigation.item` | Un singolo link all'interno della barra laterale |
| `navigation.group` | L'intestazione di un gruppo di navigazione comprimibile nella barra laterale |
| `home.page` | La home page in modalità contenuto |
| `home.collection-card` | La scheda di una singola collection nella home page |
| `studio.home` | La pagina iniziale di Studio |
| `auth.login` | La schermata mostrata quando è necessario l'accesso |

### Disegnati all'interno di una collection

<span class="since-badge" data-since="0.43">Da 0.43</span>

Questi vanno in `<Corabase slots>` (ogni tabella) o negli `slots` di una singola tabella.

| Slot | La parte |
|---|---|
| `collection.view` | L'intera pagina della collection |
| `collection.table` | La visualizzazione a foglio di calcolo |
| `collection.card` | Una singola scheda della vista a schede |
| `collection.empty-state` | Ciò che una collection mostra quando non ha righe |
| `collection.action-bar` | I pulsanti della barra degli strumenti sopra la tabella o le schede |
| `collection.filter-field` | L'input di filtro di una singola colonna |
| `row.form` | Il form di una riga, per crearla o modificarla |
| `form.action-bar` | La barra di salvataggio e annullamento del form |
| `row.detail` | La vista in sola lettura di una riga |
| `row.side-panel` | Il pannello laterale che contiene il form o la vista di dettaglio di una riga |
| `row.preview` | Il chip di anteprima di un riferimento |
| `row.missing-reference` | Ciò che mostra un riferimento a una riga mancante |

Il tuo componente riceve ciò che riceveva la parte predefinita, tipizzato in base allo slot:
`SlotComponentProps<"row.form">` da `@corabase/cms` corrisponde alle props più
`OriginalComponent`, e `SlotRegistry["row.form"]` alle sole props. La maggior parte
è esportata anche con il proprio nome: `CollectionEmptyStateProps`,
`FilterFieldBindingProps`, `RowFormBindingProps`, `RowFormActionsProps`,
`CollectionTableBindingProps`, `DetailViewBindingProps`,
`DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`,
`NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) e
`LoginViewProps` (`@corabase/app`).

### Cosa deve rispettare un componente `collection.view`

`collection.view` è ciò che viene disegnato da un `CollectionPanel`, quindi le props del pannello raggiungono
il tuo componente come `CollectionViewBindingProps` (`@corabase/cms`), propagate (spread) su quelle
della collection stessa. Un componente sostitutivo che le ignora compromette ogni pagina in cui è incorporata
la collection. Rispetta almeno queste:

| Prop | Cosa si aspetta il chiamante |
|---|---|
| `collectionOverrides` | Le modifiche apportate dal chiamante alla collection (un filtro fisso, un ordinamento, la modalità di visualizzazione), applicate sulla collection registrata |
| `fields` | Solo queste proprietà, in questo ordine: le colonne e ciò da cui vengono popolate le righe dell'elenco e le schede |
| `highlightedIds` | Gli id delle righe visualizzate come selezionate; `[]` per nessuna |
| `onRowClick` | Chiamato con la riga selezionata (come inviata dal server) e il relativo id, anziché aprirla. L'`onRowClick` del pannello stesso |

Il pannello passa anche `viewMode` (la modalità in cui aprire), `toolbar` (la barra degli strumenti
da disegnare, `null` per nessuna) e `title` (`false` per non mostrare alcun titolo), dove impostati
dal relativo chiamante. La parte predefinita gestisce tutti questi parametri; un componente
che renderizza `OriginalComponent` anziché sostituirlo può passarli direttamente.

Per iniziare dalla parte predefinita anziché da zero, copia il relativo codice sorgente nel
tuo progetto e inserisci la copia nello slot: ogni parte tranne `collection.view`,
`row.detail`, `studio.home` e il drag-and-drop della home page si compila tramite le importazioni di pacchetto.
Consulta [Copia di una parte predefinita](/docs/frontend/customizing#copying-a-built-in-part).

## Correlati

- [Slot](/docs/frontend/slots/) — tutti gli slot, quelli che aggiungono elementi a una parte oltre a questi
- [Temi e personalizzazione del brand](/docs/frontend/theming/) — ridefinire lo stile dell'admin tramite token anziché componenti
- [Estendere Corabase](/docs/frontend/extending/) — i punti di estensione che non richiedono un componente personalizzato
- [Campi personalizzati](/docs/frontend/custom-fields/) — sostituire l'editor di una singola proprietà anziché una parte
