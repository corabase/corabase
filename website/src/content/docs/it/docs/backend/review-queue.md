---
sourceHash: dbb5431214c4d495
title: Coda di revisione
sidebar_label: Coda di revisione
description: Lascia che gli agenti propongano inserimenti, aggiornamenti ed eliminazioni mentre le persone li approvano nel pannello di amministrazione, con @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` mette una persona tra un agente e i tuoi dati. L'agente propone una modifica. Nella tabella non si muove nulla finché qualcuno che revisiona quella tabella non la approva nel pannello di amministrazione.

È un plugin, fuori dai pacchetti principali, con tre punti di ingresso:

| Ingresso | Caricato da | Cosa contiene |
|---|---|---|
| `@corabase/plugin-review/config` | i file delle tabelle, la funzione, il pannello | I tipi di configurazione, `reviewRls()`, i controlli della configurazione |
| `@corabase/plugin-review/server` | il backend | `reviewFunction()`: proporre, elencare, approvare, rifiutare. `reviewTools()`: lo stesso tramite MCP |
| `@corabase/plugin-review` | il pannello di amministrazione | `useReviewPlugin()`: la coda di revisione |

Ci sono due modi per revisionare una tabella.

- **Tabella di proposte.** Una proposta viene registrata in `cora.staged_changes`, accanto alla tabella. La riga resta intatta finché un revisore non approva, e l'approvazione esegue la scrittura sotto la row-level security del revisore stesso.
- **Campo di stato.** La riga porta il proprio stato di revisione in una colonna come `status`. Un ruolo agente può scrivere solo righe nello stato in attesa, cosa che Postgres impone con una policy restrittiva. Un revisore approva impostando la colonna sul valore approvato.

## Dichiara la revisione una volta sola

Il server e il pannello di amministrazione leggono lo stesso oggetto, quindi tienilo in un unico file. Le sue chiavi sono gli slug delle tabelle:

```typescript
// backend/review.ts
import type { ReviewConfig, StateFieldReview } from "@corabase/plugin-review/config";

// Rows carry their own state.
export const postsReview: StateFieldReview = {
    mode: "state-field",
    field: "status",
    pendingValue: "draft",
    approvedValue: "published",
    rejectedValue: "rejected",
    agentRoles: ["agent"],
    reviewerRoles: ["editor"]
};

export const review: ReviewConfig = {
    collections: {
        // Proposals wait beside the table.
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] },
        posts: postsReview
    }
};
```

Il ruolo `admin` può sempre revisionare. In una tabella di proposte, gli `agentRoles` sono i ruoli che possono proporre oltre ai revisori. Se li ometti, può farlo qualsiasi chiamante autenticato. In un campo di stato, gli `agentRoles` sono i ruoli vincolati a `pendingValue`. Se li ometti, lo è ogni chiamante che non è un revisore.

## Tabella di proposte: registra la funzione

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

Il nome del file è il nome della funzione, quindi le sue route rispondono sotto `/api/functions/review`. [Custom Functions](/docs/backend/custom-functions) spiega come vengono caricate le funzioni. Imposta `functionName` nella configurazione se la registri con un altro nome.

A decidere chi raggiunge le righe è sempre l'`rls` della tabella. L'agente deve poter leggere una riga per proporne una modifica, e il revisore deve poterla leggere e scrivere. Con `rls: "admin-only"` l'agente riceve un `404` e solo gli amministratori possono approvare:

```typescript
// backend/schema/orders.ts
import { col, defineTable } from "@corabase/server/schema";

export const orders = defineTable("orders", {
    columns: {
        id: col.serial().primaryKey(),
        total: col.numeric({ precision: 10, scale: 2 }).notNull()
    },
    rls: [
        { operation: "select", roles: ["agent", "ops"] },
        { operations: ["insert", "update", "delete"], roles: ["ops"] }
    ]
});
```

| Route | Cosa fa |
|---|---|
| `POST /changes` | Propone `{ collection, operation, recordId?, data?, reason? }`. `operation` è `insert`, `update` o `delete`. Risponde `201` con la modifica in attesa |
| `GET /changes?collection=&status=` | Le modifiche che il chiamante revisiona, e le sue proposte |
| `GET /changes/count?collection=&status=` | Quante sono |
| `POST /changes/:id/approve` | Applica una modifica. `{ note }` facoltativo |
| `POST /changes/:id/reject` | Rifiuta una modifica. `{ note }` facoltativo |
| `POST /changes/batch` | `{ action, ids, note? }`: un'approvazione applica tutte le modifiche in un'unica transazione, o nessuna |

`cora.staged_changes` viene creata al primo utilizzo. Il ruolo di database degli utenti finali non ha alcun diritto su di essa, quindi le proposte si leggono e si decidono solo attraverso il plugin.

Un backend con [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) non crea nulla, e risponde `503 REVIEW_STORE_MISSING` finché la tabella non esiste. Creala con il ruolo proprietario dello schema `cora`, e consenti al ruolo del backend di leggerla, inserirvi righe e aggiornarle:

```sql
CREATE TABLE cora.staged_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    collection_slug TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('insert', 'update', 'delete')),
    target_record_id TEXT,
    before_data JSONB,
    baseline_data JSONB,
    proposed_data JSONB,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    actor_type TEXT NOT NULL DEFAULT 'api_key',
    actor_id TEXT,
    actor_label TEXT,
    reason TEXT,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_staged_changes_lookup ON cora.staged_changes (collection_slug, status, created_at DESC);
REVOKE ALL ON cora.staged_changes FROM cora_user;
```

### Dai all'agente una chiave che può solo proporre

`data:stage` permette a una credenziale di proporre modifiche e nient'altro. Le scritture via REST, bulk, batch, realtime e MCP richiedono `data:write` o `data:delete`, quindi una chiave che non li ha viene rifiutata ovunque con `403 SCOPE_MISSING`. Restringila a una tabella come si restringe ogni scope sui dati. `ADMIN_TOKEN` è l'access token di un amministratore:

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

La chiave può anche leggere lo schema delle sue tabelle (colonne, tipi e relazioni), che le serve per proporre. Per le righe serve `data:read`.

L'agente propone con la chiave che ha ricevuto:

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

Non aggiungere `functions:invoke`: alla funzione di revisione basta `data:stage`, mentre `functions:invoke` permetterebbe alla chiave di chiamare le altre tue funzioni, che possono fare tutto ciò che fa il loro codice.

### Lascia che un assistente proponga tramite MCP

`reviewTools()` aggiunge `propose_change` e `list_proposed_changes` a [`/mcp`](/docs/ai/remote-mcp), e `list_review_queue`, descritto [più sotto](#leggi-la-coda-nellapp-di-un-assistente):

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Per proporre, e per elencare ciò che è stato proposto, serve `data:stage`. L'endpoint offre allora quello scope nella sua pagina di consenso, e un client che non nomina alcuno scope ottiene `data:read data:stage`: può leggere e proporre, e non gli vengono mai mostrati i tool che scrivono. Un assistente viene registrato come sé stesso, quindi la persona per cui lavora può approvare ciò che ha proposto.

### Leggi la coda nell'app di un assistente

`show_table` apre una tabella dentro la conversazione, in un client che mostra le MCP Apps. Se il tuo progetto compila un proprio pannello di amministrazione, c'è anche lì il pulsante **Review queue (N)**, che apre la coda in lettura: le stesse modifiche, motivazioni e differenze che il pannello mostra a quella persona. Legge tramite `list_review_queue`, che richiede `data:read` sulla tabella. Può chiamarlo anche l'assistente, per dire cosa è in attesa.

Lì nessuno approva o rifiuta. La vista usa la connessione dell'assistente stesso, quindi il server non potrebbe distinguere il tuo clic dall'assistente che approva ciò che ha proposto. La coda rimanda invece al pannello di amministrazione, all'indirizzo `FRONTEND_URL`. Se il tuo pannello è altrove, indica dove:

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

Senza nessuno dei due, la coda dice di decidere nel pannello di amministrazione e non mostra alcun link. Il pulsante non compare se il server connesso non ha `list_review_queue`.

### Cosa viene controllato, e quando

Una proposta è soggetta alle stesse regole di una scrittura REST: colonne private, di sola lettura e generate, `access.write`, validazione delle colonne e operazioni sui campi. Viene giudicata con i ruoli di chi propone quando viene fatta, e con quelli del revisore quando viene approvata. Un `$ref`, che nomina un'operazione precedente di un batch, viene rifiutato.

Un inserimento può indicare l'id della sua riga in `recordId`, in `data` o in entrambi. La riga viene scritta con quell'id. Due id diversi rispondono `400 RECORD_ID_MISMATCH`.

Un'approvazione è una scrittura del revisore. Viene eseguita sotto la sua row-level security, e gli hook della tabella girano con il revisore come chiamante. Un revisore che non può scrivere la riga non può approvare la modifica, che resta in attesa.

| Risposta | Quando |
|---|---|
| `409 STALE_CHANGE` | La riga non contiene più ciò che ha visto chi propone. Vengono confrontate tutte le colonne, e i collegamenti di ogni relazione che la modifica imposta, così come li legge il server. La coda segna una modifica del genere con ciò che è cambiato, e si può solo rifiutarla |
| `409 ALREADY_DECIDED` | La modifica è già stata decisa. Due approvazioni contemporanee la applicano una volta sola |
| `403 HUMAN_REVIEW_REQUIRED` | Una chiave API ha provato a decidere. Si consente con `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | Il chiamante ha proposto la modifica. Si consente con `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | La modifica imposta una colonna che il revisore non può leggere, o sostituisce collegamenti a righe che non può leggere |
| `429 TOO_MANY_PENDING` | Chi propone ha già 200 modifiche in attesa. Imposta un altro limite con `maxPendingPerProposer` |
| `404` | Il revisore non può leggere la riga a cui si riferisce la modifica |

I revisori vedono ciò che la loro row-level security permette di leggere. In una tabella con un [tenant](/docs/collections/tenancy), una proposta appartiene al tenant di chi la fa, e la vedono solo i revisori di quel tenant e gli amministratori. Una modifica la cui riga è stata nel frattempo eliminata viene mostrata agli amministratori.

Un inserimento proposto non ha ancora una riga da leggere, quindi l'`rls` della tabella viene valutato sui valori che propone. Un inserimento viene mostrato ai soli amministratori quando questo non si può stabilire: una regola in SQL grezzo, una regola che guarda in un'altra tabella, una regola su una colonna che la proposta omette, o policy tenute fuori da Corabase.

Un revisore può rifiutare la propria proposta. Chi può solo proporre non può ritirarne una.

Una colonna compilata da un hook o da un valore predefinito, come "creato da", contiene il revisore, perché è lui ad aver fatto la scrittura. Chi ha proposto resta registrato con la modifica in `cora.staged_changes`.

Due guasti lasciano la coda e la riga in disaccordo:

- Se il server si ferma tra il momento in cui segna una modifica come approvata e quello in cui scrive la riga, la modifica resta approvata e la riga è invariata.
- Se la connessione al database cade durante il commit della scrittura, la modifica torna in coda anche se la riga è stata scritta. Un aggiornamento o un'eliminazione viene allora segnalato come superato. Un inserimento che non indica un `recordId` invece no, quindi cerca la riga prima di approvarlo di nuovo.

## Campo di stato: aggiungi la policy

`reviewRls()` costruisce la policy restrittiva. Espandila nell'`rls` della tabella, dopo le regole che permettono all'agente di scrivere:

```typescript
// backend/schema/posts.ts
import { col, defineTable } from "@corabase/server/schema";
import { reviewRls } from "@corabase/plugin-review/config";
import { postsReview } from "../review";

export const posts = defineTable("posts", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        title: col.text().notNull(),
        status: col.enum(["draft", "published", "rejected"]).notNull().default("draft")
    },
    rls: [
        { operations: ["select", "insert", "update"], roles: ["agent", "editor"] },
        ...reviewRls("posts", postsReview)
    ]
});
```

Un ruolo agente può allora inserire una riga solo come `draft`, e aggiornare una riga solo finché è `draft` e resta `draft`. Postgres rifiuta tutto il resto, attraverso l'API o qualsiasi altra via sotto il ruolo utente. Il contesto server fidato, il ruolo `admin` e i ruoli dei revisori passano senza limiti.

## Aggiungi la coda al pannello di amministrazione

```tsx
import { useReviewPlugin } from "@corabase/plugin-review";
import type { ReviewConfig } from "@corabase/plugin-review/config";

// The same declaration as backend/review.ts: the frontend cannot import values from backend/.
const review: ReviewConfig = {
    collections: {
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] }
    }
};

const reviewPlugin = useReviewPlugin(review);
// <Corabase plugins={[reviewPlugin]} … />
```

Ogni tabella revisionata riceve un pulsante **Review queue (N)** accanto al selettore di vista. Apre la coda:

- una modifica proposta mostra se inserisce, aggiorna o elimina, chi l'ha proposta, la motivazione data e un confronto campo per campo con il vecchio valore barrato e quello nuovo accanto;
- una riga con campo di stato mostra i suoi campi, e Approve e Reject ne impostano lo stato.

| Tasto | Cosa fa |
|---|---|
| `j` / `k` | Successiva, precedente |
| `a` | Approva |
| `r` | Rifiuta |
| Spazio | Aggiunge la voce a una selezione, che i pulsanti in basso decidono in un unico batch |

Una nota scritta in basso viene salvata con la decisione.

La coda mostra 100 voci alla volta, quante ne può decidere un batch, con le frecce per le altre. Un valore più lungo di 240 caratteri compare tagliato, con un pulsante che lo mostra per intero.

La funzione confronta la configurazione con le tabelle del backend alla sua prima richiesta, e risponde `500 REVIEW_CONFIG_INVALID` elencando ogni problema: una colonna che non esiste o non contiene testo, o un valore fuori dal suo enum.
