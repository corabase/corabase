---
sourceHash: 62f3a892f74e6cf1
title: "Recette : Intégration de webhooks"
sidebar_label: Webhooks
description: Utilisez les hooks de table pour envoyer des webhooks à des services externes lorsque les données changent, sans maintenir la transaction d'écriture ouverte.
---

## Vue d'ensemble

Prévenez un autre service quand une ligne change. L'endroit pour le faire est le [hook de table](/docs/collections/callbacks/) `afterCommit`, et non `afterSave` ou `afterDelete`, pour deux raisons :

- **Ils s'exécutent au sein de la transaction de base de données de l'écriture.** Tout ce que vous y attendez avec `await` retient une connexion du pool et les verrous de la ligne jusqu'à ce que l'opération se termine. Un récepteur qui met dix secondes entraîne une transaction de dix secondes ; un récepteur qui ne répond jamais entraîne une transaction qui ne se termine jamais.
- **Une exception levée (`throw`) depuis `afterSave` annule l'écriture (rollback).** L'appelant reçoit un `400 CALLBACK_REJECTED` et la ligne n'est pas enregistrée. Attendre un service tiers au sein du hook transforme sa panne en une perte de vos données.

`afterCommit` s'exécute une fois l'écriture validée (commit), et jamais pour une écriture annulée.

| Il vous faut | Utilisez |
|---|---|
| Un message vers Slack, ou un appel à une API | [`afterCommit`](#envoyer-un-message-quand-une-ligne-est-créée), dans le fichier de la table |
| Des envois signés avec nouvelles tentatives, sans code | [Un webhook créé dans Studio](#webhooks-créés-dans-studio) |
| La même chose depuis le code, conservée après un crash | [`WebhookDispatcher`](#prévenir-un-autre-service-dune-nouvelle-commande) avec la file de tâches, dans un backend après `cora eject` |

## Envoyer un message quand une ligne est créée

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

Cela fonctionne dans un projet créé par `cora init` : enregistrez le fichier et le hook est actif. Définissez `SLACK_WEBHOOK_URL` dans `.env`.

- Une exception est journalisée, et la commande reste enregistrée.
- La réponse à l'appelant attend le hook : gardez donc le délai limite.
- Le message est envoyé une seule fois. Si le récepteur est hors service, ou si le processus s'arrête juste après le commit, il est perdu.

Ne passez jamais à `fetch` une URL venant de votre base de données. Le dispatcher ci-dessous refuse les adresses privées et les redirections ; `fetch` non.

## Prévenir un autre service d'une nouvelle commande

`WebhookDispatcher` est exporté depuis `@corabase/server`. `enqueueEntityChange` retourne immédiatement — le POST a lieu une fois l'écriture validée (commit), jamais pour une écriture annulée (rollback) — et le dispatcher valide la destination, signe le payload, applique un délai limite à chaque tentative et réessaie en cas d'échec.

Le code ci-dessous a besoin du backend que renvoie `initializeCorabaseBackend`. Dans un projet créé par `cora init`, c'est le runtime managé qui fait cet appel : exécutez d'abord `cora eject`, ou créez le webhook [dans Studio](#webhooks-créés-dans-studio), sans code.

Le récepteur reçoit [le JSON propre à Corabase](#ce-que-le-récepteur-reçoit) : il doit donc s'agir d'un service qui sait le lire, le vôtre ou un outil d'automatisation. Un webhook entrant Slack exige un champ `text` et refuse ce corps. Pour Slack, [envoyez vous-même le message](#envoyer-un-message-quand-une-ligne-est-créée).

Fournissez-lui la file d'attente de tâches (job queue) du backend et chaque distribution devient une ligne dans `cora.jobs` : elle survit à un déploiement ou à un crash, elle est réessayée pendant environ une journée par le worker de l'instance qui la prend en charge, et un récepteur hors service coûte des lignes, pas de la mémoire. Activez la file d'attente avec `jobs: { enabled: true }` dans `initializeCorabaseBackend`, et connectez le dispatcher une fois celui-ci retourné :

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

Seul l'identifiant du webhook est stocké sur la tâche, ainsi son secret de signature ne se retrouve jamais dans `cora.jobs`. Une destination refusée par le dispatcher, ou un récepteur qui répond par une redirection, est envoyé en rebut (dead-letter) après une seule tentative avec la raison. Tout le reste a droit à 15 tentatives sur environ une journée, puis passe à `failed`. Consultez [Webhooks durables](/docs/backend/jobs#durable-webhooks).

`setTableHooks` **remplace** les hooks déclarés par la table `orders`. Si elle en déclare déjà, conservez-les : passez `composeTableHooks(declared, { afterSave })`, avec `composeTableHooks` issu de `@corabase/server/schema` et `declared` étant les propres `hooks` de la table (`orders.config.hooks`). Consultez [Combiner des ensembles de hooks](/docs/collections/callbacks/#combining-hook-sets).

### Ordre d'arrivée

Les livraisons peuvent arriver dans un autre ordre que celui des changements : plusieurs sont envoyées en même temps, et une livraison échouée est retentée plus tard. Si l'ordre compte, comparez une valeur de la ligne, comme son `updated_at`, avec la dernière que vous avez traitée.

### Sans file d'attente de tâches

Omettez `jobQueue` — ou exécutez votre code là où le backend n'a pas de file d'attente de jobs — et les distributions sont mises en file d'attente en mémoire, dans le processus à l'origine de la modification. C'est plus simple, et cela suffit pour une notification que vous pouvez vous permettre de perdre :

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

Gardez le dispatcher en dehors du fichier de table lui-même. `backend/schema` est chargé par chaque commande qui lit le schéma — `cora db push`, `generate-sdk`, `doctor` — et un dispatcher instancié au début du fichier le serait par chacune d'entre elles. Rattachez-le là où le backend est initialisé, comme illustré ci-dessus.

Un crash ou un déploiement entre le commit et la distribution abandonne l'événement. Chaque webhook dispose de sa propre file d'attente, de sorte qu'un récepteur hors service ne retarde que ses propres distributions, jamais celles d'un autre webhook. La file d'attente de chaque webhook contient au maximum 10 000 distributions en attente ; lorsqu'elle est pleine, toute nouvelle distribution est refusée et signalée à `onDelivery` avec `success: false`, `statusCode: 0`, `attemptNumber: 0` et `responseBody: "queue full"`, et les logs du serveur l'indiquent une fois. Le serveur laisse aux webhooks créés dans Studio jusqu'à cinq secondes pour finir quand il s'arrête. Un dispatcher que vous construisez, c'est à vous de le terminer : appelez `await dispatcher.flush(10_000)` lors de l'arrêt : il attend ce qui est en file d'attente et résout `false` si le temps imparti s'épuise en premier, car un récepteur hors service peut retenir chacune de ses distributions pendant un maximum d'environ 36 secondes de nouvelles tentatives.

### Ce que le récepteur reçoit

Chaque distribution est une requête `POST` avec un corps JSON et les en-têtes suivants :

| En-tête | Valeur |
| --- | --- |
| `X-Webhook-Id` | L'`id` du webhook |
| `X-Webhook-Event` | `INSERT`, `UPDATE` ou `DELETE` |
| `X-Webhook-Delivery` | Un identifiant par distribution, identique à chaque tentative |
| `X-Webhook-Attempt` | Le numéro de la tentative en cours, à partir de `1` |
| `X-Webhook-Signature` | `sha256=` et le HMAC-SHA256 hexadécimal du corps brut, signé avec le `secret` du webhook (uniquement lorsqu'il en a un) |

Le corps dit ce qui a changé :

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

`old_record` n'est présent que pour un `UPDATE`.

Les distributions s'effectuent au moins une fois (« at-least-once ») : un récepteur qui répond trop lentement, ou un worker qui s'interrompt après le `POST`, signifie que la même distribution arrivera à nouveau. Dédupliquez sur `X-Webhook-Delivery`, et vérifiez la signature sur le corps brut exactement tel qu'il a été reçu — avant de le parser :

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function isSignedByCorabase(rawBody: string, header: string | null, secret: string): boolean {
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
    const received = Buffer.from(header ?? "");
    return received.length === expected.length && timingSafeEqual(received, expected);
}
```

### Webhooks créés dans Studio

La vue **Webhooks** de Studio fait les mêmes livraisons sans code. Un webhook y nomme une table, ou « All tables » (`*`), c'est-à-dire toutes vos tables, y compris celles que vous déclarez dans `cora`. Les utilisateurs, les sessions, les clés d'API et les autres tables de Corabase ne sont envoyés qu'à un webhook qui les nomme. Deux choses à savoir avant de choisir « All tables » :

- Si le récepteur réécrit dans votre API, chaque livraison provoque la suivante. Nommez plutôt les tables dont il doit être informé.
- Chaque écriture lit d'abord la ligne stockée, pour remplir `old_record`.

Une inscription ou une connexion par fournisseur écrit l'utilisateur directement et n'envoie donc aucun webhook. Utilisez pour cela les [hooks d'authentification](/docs/backend/authentication/), comme `afterUserCreate`.

## Synchronisation vers une API externe

`afterCommit` s'exécute aussi pour les mises à jour et les suppressions. Lors d'une suppression, `values` est la ligne telle qu'elle était. Passez cet ensemble comme `hooks` de la table :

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

## Gestion des erreurs

`afterSaveError` s'exécute lorsque l'enregistrement — ou tout hook `afterSave` — lève une exception. Il s'agit d'un hook de notification, pas de récupération : la transaction est annulée (rollback), la ligne n'est pas enregistrée, et **l'erreur est à nouveau levée après son exécution**. Lors d'une requête, il s'exécute une fois le rollback terminé, en dehors de la transaction ayant échoué, de sorte qu'une distribution confiée à la file d'attente du dispatcher est conservée plutôt qu'annulée avec l'écriture.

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

Si un échec ne doit *pas* coûter son écriture à l'utilisateur, il ne doit pas lever d'erreur hors de `afterSave` — interceptez-la (`catch`) sur place, ou faites le travail dans `afterCommit`.

## Prochaines étapes

- **[Hooks de table](/docs/collections/callbacks)** — Référence complète des hooks
- **[Recette CMS de blog](/docs/recipes/blog-cms)** — Exemple complet de blog
