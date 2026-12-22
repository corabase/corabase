---
sourceHash: eaeb9ac882681eff
title: Estendere Corabase
sidebar_label: Estendere Corabase
description: Una guida alle decisioni per scegliere il meccanismo di estensione corretto — plugin, slot, slot di parte, viste entità, azioni e altro ancora.
---

## Panoramica

Corabase offre circa una dozzina di meccanismi di estensione: plugin, slot, viste entità, azioni, campi personalizzati e altro ancora. Ognuno di essi ha come obiettivo un ambito diverso (a livello di app, per collezione, per entità, per proprietà) e una parte diversa della UI.

Questa guida ti aiuta a scegliere il meccanismo adatto al tuo caso d'uso, rimandando poi alla documentazione di riferimento dettagliata per ciascuno.

:::tip[Inizia dal modello, non dall'elenco]
Sotto il cofano, ogni meccanismo riportato di seguito è la stessa cosa: un componente React inserito in una posizione. [Personalizzare l'Admin](/docs/frontend/customizing) spiega questo modello in una singola pagina — blocchi di base, hook, posizioni — con ricette testate per un singleton delle impostazioni, impostazioni per utente, un'azione di massa, una vista calendario, una dashboard e una schermata di login personalizzata. Leggilo prima; torna qui per scegliere la posizione.
:::

Tutto ciò che trovi qui riguarda il **pannello di amministrazione**. Per il server — restringere una lettura,
aggiungere una route, incorporare il driver nel proprio processo, `cora eject` — consulta
[Corabase non fa X](/docs/backend/extending), che offre lo stesso tipo di tabella
per il backend.

## Tabella delle decisioni

| Voglio… | Meccanismo | Ambito | Riferimento |
|---|---|---|---|
| Sostituire l'app bar | slot `shell.app-bar` | app | [Sostituire le parti predefinite](/docs/frontend/component-overrides) |
| Sostituire la pagina di login | slot `auth.login` | app | [Sostituire le parti predefinite](/docs/frontend/component-overrides) |
| Sostituire la home page | slot `home.page` | app | [Sostituire le parti predefinite](/docs/frontend/component-overrides) |
| Modificare completamente l'aspetto del form di una tabella | `formView` in `customizeTable` | table | [in basso](#formview) |
| Sostituire una parte all'interno della collezione di una tabella | `slots` in `customizeTable` (`row.form`, `collection.card`, …) | table | [Sostituire le parti predefinite](/docs/frontend/component-overrides#for-one-table) |
| Sostituire una parte all'interno di ogni collezione | `slots` su `<Corabase>` (`row.form`, `collection.card`, …) | app | [Sostituire le parti predefinite](/docs/frontend/component-overrides) |
| Aggiungere un pulsante alla barra degli strumenti della collezione | `Actions` in `customizeTable` | table | [Azioni entità](/docs/frontend/entity-actions#collection-actions) |
| Iniettare UI in uno slot della barra degli strumenti della collezione | slot `collection.actions` | app/plugin | [Slot](/docs/frontend/slots) |
| Aggiungere una colonna calcolata a una tabella | `additionalFields` in `customizeTable` | table | [Colonne aggiuntive](/docs/frontend/additional-columns) |
| Sostituire il controllo di un campo | `Field` in `customizeTable` | field | [Campi personalizzati](/docs/frontend/custom-fields) |
| Registrare un tipo di campo riutilizzabile | `propertyConfigs` | app | [Campi personalizzati](/docs/frontend/custom-fields#a-reusable-field-type) |
| Aggiungere una scheda (tab) entità | `rowViews` in `customizeTable` | entity | [Viste entità](/docs/frontend/entity-views) |
| Renderizzare le righe di una tabella in modo diverso | `customViews` in `customizeTable` | table | [in basso](#modalità-di-visualizzazione-personalizzate-custom-view-modes) |
| Aggiungere un'azione contestuale/di riga o un pulsante entità | `rowActions` in `customizeTable` | entity | [Azioni entità](/docs/frontend/entity-actions) |
| Inserire una cifra/grafico sulla card di una collezione nella home page | slot `home.card.widget` | app/plugin | [Slot](/docs/frontend/slots) |
| Iniettare UI in una posizione specifica del chrome dell'interfaccia | `slots` | app/plugin | [Slot](/docs/frontend/slots) |
| Distribuire più estensioni come un'unica unità installabile | `plugins` | app | [Plugin](/docs/plugins) |
| Personalizzare lo stile di ciò che ho appena creato | `@corabase/ui` + token del tema | qualsiasi | [Stile della UI personalizzata](/docs/frontend/styling) |

:::tip[Qualsiasi cosa tu scelga, costruiscila usando il kit]
Ogni meccanismo di seguito ti fornisce un componente React senza imporre come
riempirlo. Usa i componenti di `@corabase/ui` e i token colore del tema anziché
CSS scritto a mano: una vista personalizzata è pur sempre una vista di amministrazione,
e un colore hardcoded risulterà invisibile in uno dei due temi. Consulta
[Stile della UI personalizzata](/docs/frontend/styling).
:::

## I meccanismi nel dettaglio

### Plugin

**Ambito:** app.

Un plugin raggruppa collezioni iniettate o modificate, viste, contributi a slot (inclusi gli slot di parte), wrapper di campi, provider, hook e callback del ciclo di vita in un'unica unità installabile. Le viste entità, le azioni entità e `propertyConfigs` non sono campi dei plugin: vanno impostati su `<Corabase>` o nel `customizeTable` di una tabella.

→ [Riferimento plugin](/docs/plugins)

### Slot

**Ambito:** app (forniti per slot).

Gli slot sono le posizioni nella struttura (chrome) del CMS in cui va inserito un componente. Registri un componente React indicando il nome di uno slot ed esso viene renderizzato in quella posizione, ricevendo le prop tipizzate dal nome dello slot. 26 di essi aggiungono elementi a una parte — la home page, la navigazione, le viste delle collezioni, i form, le righe, i campi del form e l'app bar — e altri 20 sono slot di parte, che contengono una parte integrata (vedi sotto). Ciascuno di essi viene renderizzato.

→ [Riferimento slot](/docs/frontend/slots)

### Slot di parte

<span class="since-badge" data-since="0.43">Da 0.43</span>

**Ambito:** a livello di app, o una sola tabella per le parti disegnate all'interno di una collezione.

Uno slot di parte contiene una parte integrata. Il tuo componente ne prende il posto e riceve le prop della parte e `OriginalComponent`: renderizzalo per avvolgere la parte, omettilo per sostituirla.

20 slot di parte in due livelli:

**Disegnati una sola volta per l'app (8):**
- `shell.app-bar`
- `shell.drawer`
- `navigation.item`
- `navigation.group`
- `home.page`
- `home.collection-card`
- `studio.home`
- `auth.login`

**Disegnati all'interno di una collezione (12):**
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

**Precedenza:** Gli `slots` di una tabella si applicano al di sopra di quelli dell'app per lo stesso slot: un componente della tabella che omette `OriginalComponent` sostituisce entrambi, mentre uno che lo renderizza racchiude quello dell'app. Gli slot di parte a livello di app (`shell.*`, `navigation.*`, `home.*`, `studio.home`, `auth.login`) accettano componenti solo da `<Corabase slots>` e dai plugin.

→ [Sostituire le parti predefinite](/docs/frontend/component-overrides)

### Viste entità

**Ambito:** entità (aggiunge schede).

Viste personalizzate che appaiono come schede (tab) nella pagina di dettaglio dell'entità. Vengono definite per tabella in `customizeTable`, oppure registrate una sola volta su `<Corabase rowViews>` (o `<CorabaseCMS rowViews>`) e richiamate tramite la loro `key` nel campo `rowViews` di una tabella.

→ [Viste entità](/docs/frontend/entity-views)

### Azioni entità

**Ambito:** entità.

Pulsanti di azione personalizzati sulle singole entità (pubblica, archivia, clona, ecc.). Definiti per tabella in `customizeTable`, oppure registrati una sola volta su `<Corabase rowActions>` (o `<CorabaseCMS rowActions>`) e richiamati tramite `key` nel campo `rowActions` di una tabella.

→ [Azioni entità](/docs/frontend/entity-actions)

### `Actions` di collezione

**Ambito:** collezione.

Componenti React a livello di toolbar che ricevono `CollectionActionsProps` (entità selezionate, table controller, contesto della collezione). Vengono renderizzati nella toolbar della collezione accanto alle azioni integrate.

**Relazione con lo slot `collection.actions`:** Entrambi sono additivi — i componenti `Actions` vengono renderizzati per primi nella toolbar, seguiti dai contributi dello slot `collection.actions`. Non si sostituiscono a vicenda.

→ [Azioni entità — Azioni di collezione](/docs/frontend/entity-actions#collection-actions)

### Modalità di visualizzazione personalizzate {#custom-view-modes}

**Ambito:** collezione (aggiunge una modalità di visualizzazione).

Una mappa, un calendario, una galleria, una timeline: un altro modo di renderizzare *le stesse righe*,
offerto nel selettore delle viste della collezione accanto a Elenco, Tabella, Schede e Kanban (Board).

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

Oppure registra il componente una volta e richiamalo tramite chiave:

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

`Builder` riceve il `tableController` attivo, quindi la vista eredita i filtri
della collezione, la casella di ricerca, l'ordinamento, la paginazione, i controlli dei permessi
e il pannello laterale dell'entità — questo è il motivo principale per dichiararne una invece di
creare una `AppView`:

```tsx
function MapView({ tableController, onRowClick }: CollectionCustomViewParams) {
    return <MapCanvas
        markers={tableController.rows.map(row => row.location)}
        onMarkerClick={i => onRowClick?.(tableController.rows[i])}
    />;
}
```

Le righe sono quelle restituite dal server, nella struttura restituita da `useRows`: date come stringhe ISO,
un belongsTo come colonna della chiave esterna e una relazione caricata dalla vista nidificata
sotto il rispettivo nome. Una riga ha una colonna `id` solo se la sua tabella la possiede; il relativo id si trova
accanto, `tableController.ids[i]` per `tableController.rows[i]`.
`highlightedIds` contiene gli id delle righe che la vista visualizza come selezionate, e
anche `selectionController` opera con id e righe:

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

Selezionare la vista aggiorna `?__view=`, persiste al ricaricamento della pagina e viene memorizzato per ciascun utente.
È sufficiente dichiararne una per renderla disponibile — è necessario impostare `enabledViews` solo quando desideri
*rimuovere le viste integrate*. Con una sola voce, il selettore viene nascosto.

**Questo non è il modo per creare una vista che abbraccia più collezioni.** Una modalità di visualizzazione
è un rendering alternativo della query di una singola collezione. Se il tuo componente ignora
`tableController` ed esegue il fetch di quattro tabelle per conto proprio, dovrebbe essere una
[`AppView`](/docs/frontend#custom-views) — la toolbar sovrastante, con la sua casella di ricerca
e il conteggio dei record, descriverebbe una query che il componente non renderizza affatto.

### `formView`

**Ambito:** collezione.

Sostituisce l'intero form di default dell'entità con un componente personalizzato, impostato con
`formView: { Builder, includeActions }` in `customizeTable`; consulta
[Sostituire il form](/docs/frontend/form-layout/#replacing-the-form).
`includeActions` (predefinito `true`) mantiene i pulsanti Salva e Annulla nella barra.

Usalo quando hai bisogno di un layout completamente personalizzato per la modifica dei record di una tabella.
Per modifiche minori, è preferibile utilizzare lo slot di parte `row.form` negli `slots` della tabella.

Il Builder viene renderizzato all'interno del form del record e riceve il suo `formContext` attivo: scrivi con `formContext.setFieldValue` e il pulsante Salva della barra memorizzerà il record. Nei casi in cui il record non può essere modificato — la vista di dettaglio in sola lettura o un utente privo dei permessi di modifica — `formContext.disabled` è `true` e i tentativi di scrittura generano un errore. Imposta `includeActions: false` se il tuo Builder gestisce il salvataggio autonomamente tramite `formContext.submit()`.

### `additionalFields`

**Ambito:** collezione.

Colonne calcolate mostrate nella tabella della collezione. Non corrispondono a colonne memorizzate nel database: vengono calcolate al momento del rendering.

→ [Colonne aggiuntive](/docs/frontend/additional-columns)

### `propertyConfigs`

**Ambito:** tipo di proprietà.

Tipi di campo riutilizzabili, registrati una sola volta su `<Corabase propertyConfigs>` e richiamati tramite il `propertyConfig` di un campo.

→ [Campi personalizzati](/docs/frontend/custom-fields)

## Non solo pannello di amministrazione

Se ciò che desideri modificare è il comportamento del server anziché ciò che mostra il
pannello, questa non è la pagina giusta. Il server ha la sua scala di opzioni:

| Voglio… | Livello | Riferimento |
|---|---|---|
| Restringere quali righe vengono restituite da una lettura | hook `beforeQuery` | [Estendere il server](/docs/backend/extending#2-table-hooks) |
| Oscurare un valore in uscita | hook `afterRead` | [Hook di tabella](/docs/collections/callbacks) |
| Aggiungere un endpoint personalizzato | funzione personalizzata | [Funzioni personalizzate](/docs/backend/custom-functions) |
| Fare in modo che la ricerca trovi sottostringhe *e* ignori gli accenti | `search.mode: "hybrid"` | [Ricerca](/docs/backend/search) |
| Gestire direttamente il processo del server | server personalizzato, poi `cora eject` | [Estendere il server](/docs/backend/extending) |

→ [Corabase non fa X](/docs/backend/extending)

## Riepilogo delle precedenze

- **Gli `slots` di una tabella si applicano al di sopra di quelli dell'app** in uno slot di parte all'interno della sua collezione. Un componente della tabella che omette `OriginalComponent` sostituisce entrambi; uno che lo renderizza racchiude quello dell'app, se presente. Consulta [Sostituire le parti predefinite](/docs/frontend/component-overrides#when-the-app-and-a-table-both-fill-a-part-slot).
- **Le `Actions` di collezione e lo slot `collection.actions` sono additivi** — le `Actions` vengono renderizzate per prime, seguite dai contributi dello slot.
- **`rowActions` ed `rowViews` a livello di app costituiscono un registro, non dei valori predefiniti:** una tabella mostra una voce solo quando il proprio `rowActions` / `rowViews` in `customizeTable` ne specifica la `key`.
- **I plugin vengono applicati nell'ordine dell'array `plugins`**, non in base a `key`. I contributi agli slot vengono renderizzati in base al loro `order` (il valore più basso per primo, 50 per impostazione predefinita), e a parità di valore mantengono tale ordine. I wrapper di campo provenienti da più plugin si compongono in quest'ordine, con quello del primo plugin posizionato più all'interno. Consulta [Plugin](/docs/plugins#field-wrappers-from-several-plugins).
