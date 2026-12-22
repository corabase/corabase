---
sourceHash: 2636345e59ab90d3
title: Slot
sidebar_label: Slot
description: Riferimento per tutti gli slot di Corabase — le posizioni con nome in cui va inserito il tuo componente, accanto a una parte integrata o al suo posto.
---

## Panoramica

Gli slot sono le posizioni con nome in cui inserisci il tuo componente React: un unico modo, una voce `{ slot, Component }`, per ogni posizione. Il nome di ciascuno slot determina il tipo delle prop che il tuo componente riceve. Corabase ne ha 46: 26 che aggiungono elementi a una parte — la home page, la navigazione, le viste delle collezioni, i form delle righe, la barra dell'applicazione e altro ancora — e 20 [slot di parte](#slot-di-parte) che contengono una parte integrata, dove il tuo componente la sostituisce o la avvolge.

Tutti gli slot presenti nella tabella seguente vengono renderizzati. Se registri un componente per uno di essi e non vedi nulla, il problema risiede nel tuo componente o nelle sue prop, non nello slot — `UNRENDERED_SLOTS` in `@corabase/cms-types` è vuoto, e un test ricava tale elenco scansionando i punti di rendering, quindi uno slot non può essere dichiarato qui senza averne uno.

## Utilizzo

### Tramite la prop `<Corabase>`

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

### Tramite `customizeTable`, per una sola tabella

<span class="since-badge" data-since="0.43">Da 0.43</span>

Uno slot disegnato all'interno di una collezione (`collection.*`, `row.*`, `form.*`,
`field.*`, `kanban.*`) accetta componenti anche dagli `slots` di una singola tabella, al di sopra
di quelli dell'app:

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### Tramite plugin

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
`order` controlla l'ordine di rendering: i valori più bassi vengono renderizzati per primi. Il valore predefinito è `50`.
:::

## Slot disponibili

#### Home Page

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Azioni nell'intestazione della home page |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Schede aggiuntive nella home page |
| `home.children.start` | `PluginGenericProps` | Contenuto all'inizio della home page |
| `home.children.end` | `PluginGenericProps` | Contenuto alla fine della home page |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Widget compatto all'interno di una scheda di collezione della home page |
| `home.collection.actions` | `PluginHomePageActionsProps` | Azioni sulle schede di collezione della home page |

#### Navigazione

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Sotto il logo nel drawer della barra laterale |
| `navigation.footer` | `NavigationSlotProps` | Sopra il toggle di compressione in fondo al drawer |

#### Vista Collezione

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | Azioni della barra degli strumenti sul lato finale (dopo `Actions` della collezione) |
| `collection.actions.start` | `CollectionActionsProps` | Azioni della barra degli strumenti sul lato iniziale (accanto ai filtri) |
| `collection.header.action` | `CollectionHeaderActionProps` | Pulsanti di azione nell'intestazione di colonna |
| `collection.add-column` | `CollectionAddColumnProps` | Area "Aggiungi colonna" nell'intestazione della tabella |
| `collection.error` | `CollectionErrorProps` | Visualizzazione dello stato di errore per una collezione |
| `collection.toolbar` | `CollectionToolbarProps` | Widget aggiuntivi all'interno della riga della barra degli strumenti della collezione |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widget sopra la tabella della collezione |

Laddove a uno slot di collezione vengono passati il `tableController` o il
`selectionController` della vista, questi gestiscono le righe così come le invia il server:
`tableController.rows` (con i relativi ID nelle stesse posizioni in
`tableController.ids`, `loading`, `error` e il filtro, la ricerca e
l'ordinamento della barra degli strumenti), e una selezione per ID — `selection` è
`{ type: "rows", ids, rows }` o `{ type: "query", query, excludedIds, count }`,
e `isSelected(id)` interroga una singola riga.

#### Entità / Form

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Azioni nella barra delle azioni del form dell'entità. Riceve l'`id` del record (assente quando è nuovo), `path`, `status`, `collection` e `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Azioni sopra la barra delle azioni del form |
| `form.before` | `PluginFormActionProps` | Contenuto prima del titolo/elenco dei campi del form |
| `form.after` | `PluginFormActionProps` | Contenuto dopo l'elenco dei campi del form |
| `row.actions` | `RowActionsSlotProps` | Azioni per riga nelle tabelle delle collezioni, accanto agli strumenti di riga integrati. Riceve la riga così come inviata dal server (`row`), il relativo `id`, `path`, `collection`, il `selectionController` della tabella e il `context` |
| `field.before` | `RowFieldSlotProps` | UI inserita prima di un singolo campo del form. Riceve `propertyKey` e `property` del campo, oltre a `path` e `id` del record (assente quando è nuovo) |
| `field.after` | `RowFieldSlotProps` | UI inserita dopo un singolo campo del form |

#### Globale / Shell

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Ricerca tra collezioni, nella barra dell'applicazione accanto ai breadcrumb |
| `shell.toolbar` | `ShellToolbarProps` | Azioni di primo livello, alla fine della barra dell'applicazione |

:::note
Per un widget nella home page, usa `home.children.start`, `home.children.end`,
`home.cards` o `home.card.widget` — queste sono le quattro posizioni della home page.
Non esiste `dashboard.widget`: accettava solo il contesto, quindi non indicava alcuna
posizione su una pagina che ne aveva già quattro.

Per l'interfaccia utente dei filtri accanto a una tabella, usa `collection.toolbar` o
`collection.widgets`. Non esiste `collection.filter-panel`: l'admin non dispone di alcuna
barra laterale dei filtri in cui effettuare il rendering.
:::

#### Kanban

| Slot | Tipo di prop | Descrizione |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | UI di configurazione della bacheca kanban |
| `kanban.add-column` | `KanbanAddColumnProps` | "Aggiungi colonna" nella vista kanban |

## Slot di parte

<span class="since-badge" data-since="0.43">Da 0.43</span>

Uno slot di parte contiene una parte integrata. Ogni contributo riceve le prop della
parte e, come `OriginalComponent`, ciò di cui prende il posto: renderizzalo per
mantenere la parte all'interno della tua, omettilo per sostituirla. I contributi si
concatenano in base a `order`, prima quelli dell'app e al di sopra quelli di una tabella. Ciò che
ciascuno riceve è `SlotComponentProps<"row.form">`, descritto più avanti. Consulta
[Sostituire le parti predefinite](/docs/frontend/component-overrides).

| Slot | La parte |
|------|----------|
| `shell.app-bar` | La barra di intestazione nella parte superiore della pagina |
| `shell.drawer` | Il drawer di navigazione della barra laterale |
| `navigation.item` | Un singolo link nel drawer |
| `navigation.group` | L'intestazione di un gruppo nel drawer |
| `home.page` | La home page in modalità contenuto |
| `home.collection-card` | La scheda di una singola collezione nella home page |
| `studio.home` | La pagina iniziale di Studio |
| `auth.login` | La schermata di accesso |
| `collection.view` | L'intera pagina della collezione |
| `collection.table` | La visualizzazione a foglio di calcolo |
| `collection.card` | Una singola scheda della vista a schede |
| `collection.empty-state` | Ciò che una collezione mostra quando non ha righe, o quando nessuna corrisponde |
| `collection.action-bar` | I pulsanti della barra degli strumenti |
| `collection.filter-field` | L'input di filtro di una singola colonna |
| `row.form` | Il form di una riga |
| `form.action-bar` | La barra di salvataggio e annullamento del form |
| `row.detail` | La vista in sola lettura di una riga |
| `row.side-panel` | Il pannello laterale in cui si apre una riga |
| `row.preview` | Il chip di anteprima di un riferimento |
| `row.missing-reference` | Ciò che mostra un riferimento a una riga mancante |

## Riferimento per le prop degli slot

Ciò che uno slot passa al tuo componente è `SlotComponentProps<"name">`, esportato
da `@corabase/cms`: le prop dello slot e, per uno slot di parte, `OriginalComponent`.
I tipi delle prop sono esportati anche con i propri nomi:

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Ciascun tipo di props fornisce l'accesso al contesto pertinente alla posizione dello slot — metadati della collezione, dati dell'entità, stato di navigazione e altro ancora. Fai riferimento alle definizioni dei singoli tipi per i dettagli completi sulle proprietà.

## Correlati

- [Sostituire le parti predefinite](/docs/frontend/component-overrides/) — gli slot di parte, in dettaglio
- [Estendere Corabase](/docs/frontend/extending/) — il resto dell'area di estensione
- [Plugin](/docs/plugins/) — distribuire contenuti per gli slot come plugin
