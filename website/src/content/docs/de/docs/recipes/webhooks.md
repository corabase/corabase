---
sourceHash: 62f3a892f74e6cf1
title: "Rezept: Webhook-Integration"
sidebar_label: Webhooks
description: Verwenden Sie Table Hooks, um Webhooks an externe Dienste zu senden, wenn sich Daten ändern, ohne die Transaktion des Schreibvorgangs offenzuhalten.
---

## Übersicht

Informieren Sie einen anderen Dienst, wenn sich eine Zeile ändert. Der richtige Ort dafür ist der [Table Hook](/docs/collections/callbacks/) `afterCommit`, nicht `afterSave` oder `afterDelete`, aus zwei Gründen:

- **Sie laufen innerhalb der Datenbanktransaktion des Schreibvorgangs.** Alles, was Sie dort mit `await` abwarten, hält eine Verbindung aus dem Connection-Pool sowie die Zeilensperren (Row Locks) offen, bis eine Rückmeldung erfolgt. Ein Empfänger, der zehn Sekunden benötigt, bedeutet eine zehnsekündige Transaktion; ein Empfänger, der nie antwortet, bedeutet eine Transaktion, die niemals endet.
- **Ein Fehler (`throw`) aus `afterSave` führt zum Rollback des Schreibvorgangs.** Der Aufrufer erhält `400 CALLBACK_REJECTED` und die Zeile wird nicht gespeichert. Das Abwarten eines Drittanbieters innerhalb des Hooks macht dessen Ausfall zu Ihrem Datenverlust.

`afterCommit` läuft, sobald der Schreibvorgang committet ist, und nie für einen, der zurückgerollt wurde.

| Sie brauchen | Verwenden Sie |
|---|---|
| Eine Nachricht an Slack oder einen Aufruf einer API | [`afterCommit`](#eine-nachricht-senden-wenn-eine-zeile-angelegt-wird), in der Tabellendatei |
| Signierte Zustellungen mit Wiederholungen, ohne Code | [Einen im Studio angelegten Webhook](#im-studio-angelegte-webhooks) |
| Dasselbe aus dem Code, auch nach einem Absturz erhalten | [`WebhookDispatcher`](#einen-anderen-dienst-über-eine-neue-bestellung-informieren) mit der Job-Queue, in einem Backend nach `cora eject` |

## Eine Nachricht senden, wenn eine Zeile angelegt wird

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

Das funktioniert in einem Projekt aus `cora init`: Speichern Sie die Datei, und der Hook ist aktiv. Setzen Sie `SLACK_WEBHOOK_URL` in `.env`.

- Ein Fehler wird protokolliert, und die Bestellung bleibt gespeichert.
- Die Antwort an den Aufrufer wartet auf den Hook; behalten Sie also das Timeout bei.
- Die Nachricht wird einmal gesendet. Ist der Empfänger nicht erreichbar oder stürzt der Prozess direkt nach dem Commit ab, geht sie verloren.

Übergeben Sie `fetch` niemals eine URL aus Ihrer Datenbank. Der Dispatcher unten verweigert private Adressen und Redirects, `fetch` nicht.

## Einen anderen Dienst über eine neue Bestellung informieren

`WebhookDispatcher` wird aus `@corabase/server` exportiert. `enqueueEntityChange` kehrt sofort zurück – der POST-Request erfolgt erst, sobald der Schreibvorgang committet wurde, und niemals bei einem Rollback – und der Dispatcher validiert das Ziel, signiert die Payload, begrenzt jeden Versuch mit einer Frist (Deadline) und wiederholt fehlgeschlagene Versuche.

Der folgende Code braucht das Backend, das `initializeCorabaseBackend` zurückgibt. In einem Projekt aus `cora init` übernimmt die Managed Runtime diesen Aufruf. Führen Sie also zuerst `cora eject` aus, oder legen Sie den Webhook [in Studio](#im-studio-angelegte-webhooks) an, was keinen Code braucht.

Der Empfänger erhält [das JSON von Corabase](#was-der-empfänger-erhält), es muss also ein Dienst sein, der es liest: ein eigener oder ein Automatisierungswerkzeug. Ein Incoming Webhook von Slack verlangt ein Feld `text` und lehnt diesen Body ab. Für Slack [senden Sie die Nachricht selbst](#eine-nachricht-senden-wenn-eine-zeile-angelegt-wird).

Übergeben Sie ihm die Job-Queue des Backends, und jede Zustellung wird zu einer Zeile in `cora.jobs`: Sie übersteht ein Deployment oder einen Absturz, wird etwa einen Tag lang von dem Worker der Instanz wiederholt, die sie reserviert, und ein Empfänger, der offline ist, kostet lediglich Zeilen, keinen Arbeitsspeicher. Aktivieren Sie die Queue mit `jobs: { enabled: true }` in `initializeCorabaseBackend` und binden Sie den Dispatcher ein, sobald dieses zurückgekehrt ist:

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

Es wird nur die ID des Webhooks im Job gespeichert, sodass dessen Signaturgeheimnis (Secret) niemals in `cora.jobs` verbleibt. Ein Ziel, das der Dispatcher verweigert, oder ein Empfänger, der mit einem Redirect antwortet, wird nach einem einzigen Versuch mit der Begründung als Dead Letter behandelt. Alles andere erhält 15 Versuche über etwa einen Tag und wechselt dann zu `failed`. Siehe [Durable Webhooks](/docs/backend/jobs#durable-webhooks).

`setTableHooks` **ersetzt** die Hooks, die von der Tabelle `orders` deklariert wurden. Falls bereits Hooks vorhanden sind, behalten Sie diese bei: Übergeben Sie `composeTableHooks(declared, { afterSave })`, wobei `composeTableHooks` aus `@corabase/server/schema` stammt und `declared` die eigenen `hooks` der Tabelle darstellen (`orders.config.hooks`). Siehe [Kombinieren von Hook-Sets](/docs/collections/callbacks/#combining-hook-sets).

### Reihenfolge der Zustellung

Zustellungen können in einer anderen Reihenfolge ankommen, als die Änderungen gemacht wurden: Mehrere werden gleichzeitig gesendet, und eine fehlgeschlagene wird später erneut versucht. Wenn die Reihenfolge wichtig ist, vergleichen Sie einen Wert der Zeile, etwa ihr `updated_at`, mit dem zuletzt verarbeiteten.

### Ohne Job-Queue

Lassen Sie `jobQueue` weg – oder führen Sie den Code dort aus, wo das Backend keine Job-Queue hat –, werden die Zustellungen im Arbeitsspeicher des Prozesses eingereiht, der die Änderung vorgenommen hat. Das ist einfacher und reicht für Benachrichtigungen aus, deren Verlust verkraftbar ist:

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

Halten Sie den Dispatcher aus der Tabellendatei selbst heraus. `backend/schema` wird von jedem Befehl geladen, der das Schema einliest – `cora db push`, `generate-sdk`, `doctor` – und ein am Anfang der Datei erstellter Dispatcher würde von jedem dieser Befehle instanziiert werden. Binden Sie ihn stattdessen dort ein, wo das Backend erstellt wird, wie oben gezeigt.

Ein Absturz oder ein Deployment zwischen dem Commit und der Zustellung führt zum Verlust des Ereignisses. Jeder Webhook verfügt über eine eigene Queue, sodass ein nicht erreichbarer Empfänger nur seine eigenen Zustellungen verzögert, niemals die eines anderen Webhooks. Die Queue jedes Webhooks fasst maximal 10.000 wartende Zustellungen. Ist sie voll, wird eine neue Zustellung abgelehnt und an `onDelivery` mit `success: false`, `statusCode: 0`, `attemptNumber: 0` und `responseBody: "queue full"` gemeldet, und das Server-Log gibt dies einmalig aus. Der Server gibt den im Studio angelegten Webhooks beim Stoppen bis zu fünf Sekunden zum Fertigwerden. Einen Dispatcher, den Sie selbst bauen, müssen Sie selbst abschließen: Rufen Sie `await dispatcher.flush(10_000)` beim Herunterfahren auf: Dies wartet auf ausstehende Elemente in der Queue und gibt `false` zurück, falls das Zeitbudget zuerst erschöpft ist, da ein ausgefallener Empfänger jede seiner Zustellungen für bis zu ca. 36 Sekunden an Retry-Versuchen aufhalten kann.

### Was der Empfänger erhält

Jede Zustellung ist ein `POST`-Request mit einem JSON-Body und diesen Headern:

| Header | Wert |
| --- | --- |
| `X-Webhook-Id` | Die `id` des Webhooks |
| `X-Webhook-Event` | `INSERT`, `UPDATE` oder `DELETE` |
| `X-Webhook-Delivery` | Eine ID pro Zustellung, identisch bei jedem Versuch |
| `X-Webhook-Attempt` | Der wievielte Versuch dies ist, beginnend bei `1` |
| `X-Webhook-Signature` | `sha256=` gefolgt vom hexadezimalen HMAC-SHA256 des rohen Request-Bodys, generiert mit dem `secret` des Webhooks (nur vorhanden, wenn ein Secret konfiguriert ist) |

Der Body sagt, was sich geändert hat:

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

`old_record` gibt es nur bei einem `UPDATE`.

Die Zustellung erfolgt nach dem At-least-Once-Prinzip: Antwortet ein Empfänger zu langsam oder stürzt ein Worker nach dem `POST` ab, wird dieselbe Zustellung erneut gesendet. Führen Sie eine Deduplizierung anhand von `X-Webhook-Delivery` durch und prüfen Sie die Signatur über den Body exakt so, wie er eingetroffen ist – noch vor dem Parsen:

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function isSignedByCorabase(rawBody: string, header: string | null, secret: string): boolean {
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
    const received = Buffer.from(header ?? "");
    return received.length === expected.length && timingSafeEqual(received, expected);
}
```

### Im Studio angelegte Webhooks

Die Ansicht **Webhooks** im Studio macht dieselben Zustellungen ohne Code. Ein Webhook dort nennt eine Tabelle oder „All tables“ (`*`), also jede Ihrer Tabellen, auch die, die Sie in `cora` deklarieren. Benutzer, Sitzungen, API-Schlüssel und die übrigen Tabellen von Corabase gehen nur an einen Webhook, der sie nennt. Zwei Dinge, bevor Sie „All tables“ wählen:

- Schreibt der Empfänger in Ihre API zurück, löst jede Zustellung die nächste aus. Nennen Sie stattdessen die Tabellen, von denen er erfahren soll.
- Jeder Schreibvorgang liest zuerst die gespeicherte Zeile, um `old_record` zu füllen.

Eine Registrierung oder Anbieter-Anmeldung schreibt den Benutzer direkt und sendet daher keinen Webhook. Verwenden Sie dafür die [Auth-Hooks](/docs/backend/authentication/), etwa `afterUserCreate`.

## Synchronisierung mit einer externen API

`afterCommit` läuft auch bei Aktualisierungen und Löschungen. Bei einer Löschung ist `values` die Zeile, wie sie war. Übergeben Sie das Set als `hooks` der Tabelle:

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

## Fehlerbehandlung

`afterSaveError` wird ausgeführt, wenn der Speichervorgang – oder ein beliebiger `afterSave`-Hook – einen Fehler auslöst. Es ist ein Benachrichtigungs-Hook, keine Rettungsroutine: Die Transaktion wird zurückgerollt, die Zeile wird nicht gespeichert und **der Fehler wird nach der Ausführung erneut geworfen**. Bei einem Request läuft er, sobald das Rollback abgeschlossen ist, außerhalb der fehlgeschlagenen Transaktion. Daher bleibt eine Zustellung, die an die Queue des Dispatchers übergeben wird, erhalten, anstatt mit dem Schreibvorgang zurückgerollt zu werden.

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

Wenn ein Fehler den Benutzer *nicht* seinen Schreibvorgang kosten soll, darf er nicht aus `afterSave` heraus geworfen werden – fangen Sie ihn dort ab oder erledigen Sie die Arbeit in `afterCommit`.

## Nächste Schritte

- **[Table Hooks](/docs/collections/callbacks)** – Vollständige Hook-Referenz
- **[Blog-CMS-Rezept](/docs/recipes/blog-cms)** – Vollständiges Blog-Beispiel
