---
title: "Recipe: Webhook Integration"
sidebar_label: Webhooks
description: Use table hooks to send webhooks to external services when data changes, without holding the write's transaction open.
---

## Overview

Tell another service when a row changes. The place for it is the `afterCommit` [table hook](/docs/collections/callbacks/), not `afterSave` or `afterDelete`, for two reasons:

- **They run inside the write's database transaction.** Anything you `await` there holds a pooled
  connection and the row's locks until it comes back. A receiver that takes ten seconds is a
  ten-second transaction; a receiver that never answers is a transaction that never ends.
- **A throw from `afterSave` rolls the write back.** The caller gets a `400 CALLBACK_REJECTED` and the
  row is not saved. Awaiting a third party inside the hook makes their outage your data loss.

`afterCommit` runs once the write has committed, and never for one that rolled back.

| You need | Use |
|---|---|
| A message to Slack, or one call to an API | [`afterCommit`](#post-a-message-when-a-row-is-created), in the table file |
| Signed deliveries with retries, and no code | [A webhook made in Studio](#webhooks-made-in-studio) |
| The same from code, kept across a crash | [`WebhookDispatcher`](#tell-another-service-about-a-new-order) with the job queue, in an ejected backend |

## Post a message when a row is created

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

This works in a project from `cora init`: save the file and the hook is live. Set
`SLACK_WEBHOOK_URL` in `.env`.

- A throw is logged, and the order stays saved.
- The caller's answer waits for the hook, so keep the timeout.
- The message is sent once. A receiver that is down, or a crash right after the commit, loses it.

Never pass `fetch` a URL that came from your database. The dispatcher below refuses private
addresses and redirects; `fetch` does not.

## Tell another service about a new order

`WebhookDispatcher` is exported from `@corabase/server`. `enqueueEntityChange` returns
immediately — the POST happens once the write commits, never for one that rolls back — and the
dispatcher validates the destination, signs the payload, bounds every attempt with a deadline and
retries failures.

The code below needs the backend that `initializeCorabaseBackend` returns. In a
project from `cora init` the managed runtime makes that call, so run `cora eject`
first, or make the webhook [in Studio](#webhooks-made-in-studio), which needs no code.

The receiver gets [Corabase's own JSON](#what-the-receiver-gets), so it has to be a service that
reads it: one of yours, or an automation tool. A Slack incoming webhook wants a `text` field and
refuses this body. For Slack, [post the message yourself](#post-a-message-when-a-row-is-created).

Give it the backend's job queue and each delivery becomes a row in `cora.jobs`: it survives a
deploy or a crash, it is retried for about a day by whichever instance's worker claims it, and a
receiver that is down costs rows, not memory. Turn the queue on with
`jobs: { enabled: true }` in `initializeCorabaseBackend`, and wire the dispatcher once it has
returned:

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

Only the webhook's id is stored on the job, so its signing secret never sits in `cora.jobs`. A
destination the dispatcher refuses, or a receiver that answers with a redirect, is dead-lettered
after one attempt with the reason. Anything else gets 15 attempts over about a day, then `failed`. See
[Durable webhooks](/docs/backend/jobs#durable-webhooks).

`setTableHooks` **replaces** the hooks the `orders` table declares. If it
declares some, keep them: pass `composeTableHooks(declared, { afterSave })`,
with `composeTableHooks` from `@corabase/server/schema` and `declared` the table's own
`hooks` (`orders.config.hooks`). See
[Combining hook sets](/docs/collections/callbacks/#combining-hook-sets).

### Order of arrival

Deliveries can arrive in another order than the changes were made: several are
sent at once, and one that failed is tried again later. If the order matters,
compare a value of the row, such as its `updated_at`, with the last one you
handled.

### Without a job queue

Leave out `jobQueue` — or run where the backend has no job queue — and the
deliveries are queued in memory, in the process that made the change. That is simpler, and it is
enough for a notification you can afford to lose:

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

Keep the dispatcher out of the table file itself. `backend/schema` is loaded by every command that
reads the schema — `cora db push`, `generate-sdk`, `doctor` — and a dispatcher built at the top of
the file would be built by each of them. Attach it where the backend is created, as above.

A crash or a deploy between the commit and the delivery drops the event. Each webhook has its own
queue, so a receiver that is down delays only its own deliveries, never another webhook's.
Each webhook's queue holds at most
10,000 deliveries waiting; while it is full, a new delivery is refused and reported to `onDelivery`
with `success: false`, `statusCode: 0`, `attemptNumber: 0` and `responseBody: "queue full"`, and
the server log says so once. The server gives the webhooks made in Studio up to five seconds to
finish when it stops. A dispatcher you build is yours to finish: call
`await dispatcher.flush(10_000)` on shutdown: it waits for what
is queued and resolves `false` if the budget runs out first, because a receiver that is down can
hold each of its deliveries for up to ~36 seconds of retries.

### What the receiver gets

Every delivery is a `POST` with a JSON body and these headers:

| Header | Value |
| --- | --- |
| `X-Webhook-Id` | The webhook's `id` |
| `X-Webhook-Event` | `INSERT`, `UPDATE` or `DELETE` |
| `X-Webhook-Delivery` | One id per delivery, the same on every attempt at it |
| `X-Webhook-Attempt` | Which attempt this is, from `1` |
| `X-Webhook-Signature` | `sha256=` and the hex HMAC-SHA256 of the raw body, keyed with the webhook's `secret` (only when it has one) |

The body says what changed:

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

`old_record` is there for an `UPDATE` only.

Deliveries are at-least-once: a receiver that answered too slowly, or a worker that died after the
`POST`, means the same delivery arrives again. Deduplicate on `X-Webhook-Delivery`, and check the
signature over the body exactly as it arrived — before parsing it:

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function isSignedByCorabase(rawBody: string, header: string | null, secret: string): boolean {
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
    const received = Buffer.from(header ?? "");
    return received.length === expected.length && timingSafeEqual(received, expected);
}
```

### Webhooks made in Studio

Studio's **Webhooks** view makes the same deliveries without code. A webhook there names
one table, or "All tables" (`*`), which means every table of yours, those you declare in `cora` included. Users, sessions, API
keys and Corabase's other tables are sent only to a webhook that names them. Two things
to know before you choose "All tables":

- If the receiver writes back to your API, each delivery causes the next one. Name the
  tables it should hear about instead.
- Each write reads the stored row first, to fill `old_record`.

A sign-up or a provider sign-in writes the user directly, so it sends no webhook. Use the
[auth hooks](/docs/backend/authentication/), such as `afterUserCreate`, for those.

## Sync to External API

`afterCommit` also runs for updates and deletes. On a delete, `values` is the row as it was. Pass
the set as the table's `hooks`:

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

## Error Handling

`afterSaveError` runs when the save — or any `afterSave` hook — throws. It is a notification
hook, not a rescue: the transaction rolls back, the row is not saved, and **the error is rethrown
after it runs**. On a request it runs once the rollback is done, outside the failed transaction, so a
delivery it hands to the dispatcher's queue is kept rather than rolled back with the write.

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

If a failure should *not* cost the user their write, it must not throw out of `afterSave` — catch
it there, or do the work in `afterCommit`.

## Next Steps

- **[Table hooks](/docs/collections/callbacks)** — Full hook reference
- **[Blog CMS Recipe](/docs/recipes/blog-cms)** — Complete blog example
