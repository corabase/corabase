---
sourceHash: 62f3a892f74e6cf1
title: "Ricetta: Integrazione webhook"
sidebar_label: Webhooks
description: Usa gli hook di tabella per inviare webhook a servizi esterni quando i dati cambiano, senza mantenere aperta la transazione di scrittura.
---

## Panoramica

Avvisa un altro servizio quando una riga cambia. Il posto giusto è l'[hook di tabella](/docs/collections/callbacks/) `afterCommit`, non `afterSave` o `afterDelete`, per due motivi:

- **Vengono eseguiti all'interno della transazione di scrittura del database.** Qualsiasi operazione per cui si esegue un `await` trattiene una connessione del pool e i lock della riga finché non ritorna. Un ricevitore che impiega dieci secondi comporta una transazione di dieci secondi; un ricevitore che non risponde mai è una transazione che non termina mai.
- **Un'eccezione generata da `afterSave` esegue il rollback della scrittura.** Il chiamante riceve un `400 CALLBACK_REJECTED` e la riga non viene salvata. Attendere una terza parte all'interno dell'hook trasforma il loro disservizio nella tua perdita di dati.

`afterCommit` viene eseguito dopo il commit della scrittura, e mai per una che ha subito il rollback.

| Ti serve | Usa |
|---|---|
| Un messaggio a Slack o una chiamata a un'API | [`afterCommit`](#inviare-un-messaggio-quando-viene-creata-una-riga), nel file della tabella |
| Consegne firmate con nuovi tentativi, senza codice | [Un webhook creato in Studio](#webhook-creati-in-studio) |
| Lo stesso da codice, conservato dopo un crash | [`WebhookDispatcher`](#avvisare-un-altro-servizio-di-un-nuovo-ordine) con la coda di job, in un backend dopo `cora eject` |

## Inviare un messaggio quando viene creata una riga

```ts
// backend/schema/orders.ts
import { defineTable, col } from "@corabase/server/schema";

export const orders = defineTable("orders", {
    columns: {
        id:           col.uuid().primaryKey().defaultRandom(),
        customerName: col.text().notNull(),
        total:        col.numeric({ precision: 10, scale: 2 }).notNull(),
    },
    rls: "admin-only",
    hooks: {
        afterCommit: async ({ operation, id, values }) => {
            if (operation !== "create") return;
            const response = await fetch(process.env.SLACK_WEBHOOK_URL!, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: `New order ${id}: ${values.customerName}, $${values.total}` }),
                signal: AbortSignal.timeout(5_000),
            });
            if (!response.ok) throw new Error(`Slack answered ${response.status}`);
        },
    },
});
```

Funziona in un progetto creato con `cora init`: salva il file e l'hook è attivo. Imposta `SLACK_WEBHOOK_URL` in `.env`.

- Un'eccezione viene registrata nei log e l'ordine resta salvato.
- La risposta al chiamante attende l'hook, quindi mantieni il timeout.
- Il messaggio viene inviato una sola volta. Se il ricevitore non è disponibile, o il processo si arresta subito dopo il commit, va perso.

Non passare mai a `fetch` un URL che viene dal tuo database. Il dispatcher qui sotto rifiuta gli indirizzi privati e i reindirizzamenti; `fetch` no.

## Avvisare un altro servizio di un nuovo ordine

`WebhookDispatcher` viene esportato da `@corabase/server`. `enqueueEntityChange` ritorna immediatamente — la POST viene effettuata una volta eseguito il commit della scrittura, mai per una che subisce il rollback — e il dispatcher convalida la destinazione, firma il payload, delimita ogni tentativo con una scadenza e ritenta i fallimenti.

Il codice qui sotto ha bisogno del backend restituito da `initializeCorabaseBackend`. In un progetto creato con `cora init` quella chiamata la fa il runtime gestito: esegui prima `cora eject`, oppure crea il webhook [in Studio](#webhook-creati-in-studio), che non richiede codice.

Il destinatario riceve [il JSON di Corabase](#cosa-riceve-il-destinatario), quindi deve essere un servizio che lo legge: uno tuo o uno strumento di automazione. Un webhook in entrata di Slack richiede un campo `text` e rifiuta questo corpo. Per Slack, [invia tu il messaggio](#inviare-un-messaggio-quando-viene-creata-una-riga).

Forniscigli la coda di job del backend e ogni consegna diventerà una riga in `cora.jobs`: sopravvive a un deploy o a un crash, viene ritentata per circa un giorno dal worker dell'istanza che la prende in carico, e un ricevitore non disponibile costa righe, non memoria. Attiva la coda con `jobs: { enabled: true }` in `initializeCorabaseBackend` e collega il dispatcher una volta completata l'inizializzazione:

```typescript
import {
    WebhookDispatcher,
    WEBHOOK_DELIVERY_TASK,
    type QueuedWebhookDelivery,
    type CorabaseBackendInstance
} from "@corabase/server";

// Call once, with what `initializeCorabaseBackend({ …, jobs: { enabled: true } })` returned.
export function sendOrderWebhooks(backend: CorabaseBackendInstance): void {
    const dispatcher = new WebhookDispatcher({
        // Each delivery is a job: kept across deploys, retried by the queue.
        jobQueue: backend.jobQueue,
        // Queued deliveries return nothing to the caller, so this is where their
        // failures surface. Without it, a receiver that has been down for a week
        // looks exactly like one that is working. It is called after every
        // attempt; `givenUp` marks the last one.
        onDelivery: (result) => {
            if (result.givenUp) {
                console.error(`Webhook ${result.webhookId} gave up: ${result.statusCode} ${result.responseBody}`);
            }
        }
    });

    dispatcher.setWebhooks([
        {
            id: "wh_orders",
            url: process.env.ORDERS_WEBHOOK_URL!,
            secret: process.env.WEBHOOK_SECRET,
            events: ["INSERT"],
            table: "orders",
            enabled: true
        }
    ]);

    // The worker side: one attempt per job, and the queue's retries. Passing
    // `ctx` lets each attempt send its real `X-Webhook-Attempt`.
    backend.jobQueue?.register<QueuedWebhookDelivery>(WEBHOOK_DELIVERY_TASK, (ctx) => dispatcher.deliverQueuedJob(ctx.payload, ctx));

    backend.setTableHooks("orders", {
        afterSave: async ({ values, id, status }) => {
            if (status === "new") {
                // Returns void, immediately. The job is a row in the write's own
                // transaction, and nothing is sent until that commits.
                dispatcher.enqueueEntityChange("orders", "INSERT", String(id), values);
            }
        }
    });
}
```

Solo l'id del webhook viene memorizzato nel job, quindi il suo segreto di firma non risiede mai in `cora.jobs`. Una destinazione rifiutata dal dispatcher, o un ricevitore che risponde con un reindirizzamento, viene spostata in dead-letter dopo un tentativo con la relativa motivazione. Tutto il resto ha 15 tentativi in circa un giorno, poi passa a `failed`. Consulta [Durable webhooks](/docs/backend/jobs#durable-webhooks).

`setTableHooks` **sostituisce** gli hook dichiarati dalla tabella `orders`. Se ne dichiara già alcuni, mantienili: passa `composeTableHooks(declared, { afterSave })`, con `composeTableHooks` da `@corabase/server/schema` e `declared` corrispondente agli `hooks` della tabella stessa (`orders.config.hooks`). Consulta [Combining hook sets](/docs/collections/callbacks/#combining-hook-sets).

### Ordine di arrivo

Le consegne possono arrivare in un ordine diverso da quello delle modifiche: ne vengono inviate più di una insieme, e una fallita viene ritentata più tardi. Se l'ordine conta, confronta un valore della riga, come il suo `updated_at`, con l'ultimo che hai elaborato.

### Senza una coda di job

Ometti `jobQueue` — o esegui l'applicazione dove il backend non ha una coda di job — e le consegne verranno accodate in memoria, nel processo che ha apportato la modifica. Questo approccio è più semplice ed è sufficiente per le notifiche che ci si può permettere di perdere:

```typescript
import { WebhookDispatcher, type CorabaseBackendInstance } from "@corabase/server";

// Server-only, like the version above: call it with what `initializeCorabaseBackend` returned.
export function sendOrderWebhooks(backend: CorabaseBackendInstance): void {
    const dispatcher = new WebhookDispatcher({
        onDelivery: (result) => {
            if (!result.success) {
                console.error(`Webhook ${result.webhookId} failed: ${result.statusCode} ${result.responseBody}`);
            }
        }
    });

    dispatcher.setWebhooks([
        {
            id: "wh_orders",
            url: process.env.ORDERS_WEBHOOK_URL!,
            secret: process.env.WEBHOOK_SECRET,
            events: ["INSERT"],
            table: "orders",
            enabled: true
        }
    ]);

    backend.setTableHooks("orders", {
        afterSave: async ({ values, id, status }) => {
            if (status === "new") {
                dispatcher.enqueueEntityChange("orders", "INSERT", String(id), values);
            }
        }
    });
}
```

Mantieni il dispatcher fuori dal file della tabella stesso. `backend/schema` viene caricato da ogni comando che legge lo schema — `cora db push`, `generate-sdk`, `doctor` — e un dispatcher istanziato in cima al file verrebbe creato da ciascuno di essi. Collegalo dove viene creato il backend, come mostrato sopra.

Un crash o un deploy tra il commit e la consegna comporterà la perdita dell'evento. Ogni webhook ha la propria coda, quindi un ricevitore offline ritarderà solo le proprie consegne, mai quelle di un altro webhook. La coda di ciascun webhook può contenere al massimo 10.000 consegne in attesa; quando è piena, una nuova consegna viene rifiutata e segnalata a `onDelivery` con `success: false`, `statusCode: 0`, `attemptNumber: 0` e `responseBody: "queue full"`, e il log del server lo segnalerà una volta. Il server concede ai webhook creati in Studio fino a cinque secondi per finire quando si arresta. Un dispatcher che costruisci tu va terminato da te: chiama `await dispatcher.flush(10_000)` allo spegnimento: attende ciò che è in coda e si risolve in `false` se il tempo a disposizione si esaurisce prima, poiché un ricevitore offline può trattenere ciascuna delle sue consegne per un massimo di circa 36 secondi di tentativi.

### Cosa riceve il destinatario

Ogni consegna è una `POST` con un body JSON e questi header:

| Header | Valore |
| --- | --- |
| `X-Webhook-Id` | L'`id` del webhook |
| `X-Webhook-Event` | `INSERT`, `UPDATE` o `DELETE` |
| `X-Webhook-Delivery` | Un id per consegna, lo stesso per ogni tentativo relativo |
| `X-Webhook-Attempt` | Il numero del tentativo corrente, a partire da `1` |
| `X-Webhook-Signature` | `sha256=` e l'HMAC-SHA256 esadecimale del body grezzo, con chiave il `secret` del webhook (solo se configurato) |

Il corpo dice che cosa è cambiato:

```json
{
  "type": "UPDATE",
  "table": "orders",
  "record": { "id": 42, "status": "paid" },
  "old_record": { "id": 42, "status": "new" },
  "schema": "public",
  "timestamp": "2026-12-22T09:14:00.000Z"
}
```

`old_record` c'è solo per un `UPDATE`.

Le consegne sono at-least-once (almeno una volta): un ricevitore che risponde troppo lentamente, o un worker che si arresta in modo anomalo dopo la `POST`, comporta che la stessa consegna arrivi nuovamente. Esegui la deduplicazione su `X-Webhook-Delivery` e verifica la firma sul body esattamente come è stato ricevuto — prima di effettuarne il parsing:

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function isSignedByCorabase(rawBody: string, header: string | null, secret: string): boolean {
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
    const received = Buffer.from(header ?? "");
    return received.length === expected.length && timingSafeEqual(received, expected);
}
```

### Webhook creati in Studio

La vista **Webhooks** di Studio fa le stesse consegne senza codice. Un webhook lì nomina una tabella, o «All tables» (`*`), cioè tutte le tue tabelle, comprese quelle che dichiari in `cora`. Utenti, sessioni, chiavi API e le altre tabelle di Corabase vengono inviati solo a un webhook che le nomina. Due cose da sapere prima di scegliere «All tables»:

- Se il ricevitore riscrive nella tua API, ogni consegna causa la successiva. Nomina invece le tabelle di cui deve essere informato.
- Ogni scrittura legge prima la riga archiviata, per riempire `old_record`.

Una registrazione o un accesso tramite provider scrive l'utente direttamente, quindi non invia alcun webhook. Usa per questo gli [hook di autenticazione](/docs/backend/authentication/), come `afterUserCreate`.

## Sincronizzazione con un'API esterna

`afterCommit` viene eseguito anche per aggiornamenti ed eliminazioni. In un'eliminazione, `values` è la riga com'era. Passa l'insieme come `hooks` della tabella:

```typescript
import type { TableHooks } from "@corabase/server/schema";

type Product = { name: string; description: string; price: number; shopifyId: string | null };

export const shopifySync: TableHooks<Product> = {
    afterCommit: async ({ operation, values }) => {
        if (!values.shopifyId) return;
        const response = await fetch(`https://your-shop.myshopify.com/admin/api/2024-01/products/${values.shopifyId}.json`, {
            method: operation === "delete" ? "DELETE" : "PUT",
            headers: {
                "Content-Type": "application/json",
                "X-Shopify-Access-Token": process.env.SHOPIFY_TOKEN!
            },
            ...(operation === "delete" ? {} : {
                body: JSON.stringify({ product: { id: values.shopifyId, title: values.name, body_html: values.description } })
            }),
            signal: AbortSignal.timeout(5_000)
        });
        if (!response.ok) throw new Error(`Shopify answered ${response.status}`);
    }
};
```

## Gestione degli errori

`afterSaveError` viene eseguito quando il salvataggio — o qualsiasi hook `afterSave` — genera un'eccezione. È un hook di notifica, non di recupero: la transazione viene annullata (rollback), la riga non viene salvata e **l'errore viene rilanciato dopo la sua esecuzione**. In una richiesta viene eseguito una volta completato il rollback, all'esterno della transazione fallita, quindi una consegna inoltrata alla coda del dispatcher viene conservata anziché essere annullata insieme alla scrittura.

```typescript
import type { TableHooks } from "@corabase/server/schema";

const hooks: TableHooks = {
    afterSave: async ({ values }) => {
        // If this throws, the write is rolled back. That is the right behaviour
        // for a validation or an invariant, and the wrong one for a notification.
        await recordAuditEntry(values);
    },
    afterSaveError: async ({ id, values }) => {
        // Runs, and then the error is rethrown. Use it to alert, not to recover.
        console.error(`Save failed for row ${id}`, values);
    }
};
```

Se un fallimento *non* deve compromettere la scrittura dell'utente, non deve propagare eccezioni all'esterno di `afterSave`: intercettalo lì o svolgi il lavoro in `afterCommit`.

## Passaggi successivi

- **[Table hooks](/docs/collections/callbacks)** — Riferimento completo agli hook
- **[Blog CMS Recipe](/docs/recipes/blog-cms)** — Esempio completo di blog
