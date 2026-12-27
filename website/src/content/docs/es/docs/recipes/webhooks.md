---
sourceHash: 62f3a892f74e6cf1
title: "Receta: Integración de webhooks"
sidebar_label: Webhooks
description: Usa hooks de tabla para enviar webhooks a servicios externos cuando cambien los datos, sin mantener abierta la transacción de escritura.
---

## Descripción general

Avisa a otro servicio cuando cambia una fila. El lugar para hacerlo es el [hook de tabla](/docs/collections/callbacks/) `afterCommit`, no `afterSave` ni `afterDelete`, por dos motivos:

- **Se ejecutan dentro de la transacción de base de datos de la escritura.** Cualquier cosa a la que le apliques `await` allí retiene una conexión del pool y los bloqueos de la fila hasta que responda. Un receptor que tarda diez segundos representa una transacción de diez segundos; un receptor que nunca responde es una transacción que nunca termina.
- **Un error lanzado (throw) desde `afterSave` revierte la escritura.** El llamador recibe un `400 CALLBACK_REJECTED` y la fila no se guarda. Esperar a un servicio externo dentro del hook convierte la caída de dicho servicio en tu propia pérdida de datos.

`afterCommit` se ejecuta cuando la escritura ya se ha confirmado (commit), y nunca para una que se revirtió.

| Necesitas | Usa |
|---|---|
| Un mensaje a Slack o una llamada a una API | [`afterCommit`](#enviar-un-mensaje-cuando-se-crea-una-fila), en el archivo de la tabla |
| Entregas firmadas con reintentos, sin código | [Un webhook creado en Studio](#webhooks-creados-en-studio) |
| Lo mismo desde código, conservado tras una caída | [`WebhookDispatcher`](#avisar-a-otro-servicio-de-un-pedido-nuevo) con la cola de trabajos, en un backend con `cora eject` |

## Enviar un mensaje cuando se crea una fila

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

Esto funciona en un proyecto de `cora init`: guarda el archivo y el hook está activo. Define `SLACK_WEBHOOK_URL` en `.env`.

- Un error se registra en el log y el pedido sigue guardado.
- La respuesta al llamador espera al hook, así que conserva el tiempo límite.
- El mensaje se envía una sola vez. Si el receptor está caído, o el proceso se cae justo después del commit, se pierde.

Nunca pases a `fetch` una URL que venga de tu base de datos. El dispatcher de más abajo rechaza las direcciones privadas y las redirecciones; `fetch` no.

## Avisar a otro servicio de un pedido nuevo

`WebhookDispatcher` se exporta desde `@corabase/server`. `enqueueEntityChange` retorna inmediatamente —el POST se realiza una vez que la escritura se confirma (commit), nunca para una que se revierte— y el dispatcher valida el destino, firma el payload, limita cada intento con un tiempo límite y reintenta los fallos.

El código siguiente necesita el backend que devuelve `initializeCorabaseBackend`. En un proyecto creado con `cora init`, esa llamada la hace el runtime gestionado: ejecuta antes `cora eject`, o crea el webhook [en Studio](#webhooks-creados-en-studio), que no necesita código.

El receptor recibe [el JSON propio de Corabase](#qué-recibe-el-receptor), así que tiene que ser un servicio que lo lea: uno tuyo o una herramienta de automatización. Un webhook entrante de Slack exige un campo `text` y rechaza este cuerpo. Para Slack, [envía tú el mensaje](#enviar-un-mensaje-cuando-se-crea-una-fila).

Proporciónale la cola de trabajos (job queue) del backend y cada entrega se convertirá en una fila en `cora.jobs`: sobrevive a un despliegue o a una caída, la reintenta durante cerca de un día el worker de cualquier instancia que la reclame, y un receptor caído cuesta filas, no memoria. Activa la cola con `jobs: { enabled: true }` en `initializeCorabaseBackend`, y conecta el dispatcher una vez que haya retornado:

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

Solo el id del webhook se almacena en el trabajo, por lo que su secreto de firma nunca se guarda en `cora.jobs`. Un destino que el dispatcher rechace, o un receptor que responda con una redirección, se envía a dead-letter tras un intento junto con el motivo. Cualquier otra cosa recibe 15 intentos a lo largo de cerca de un día, y después queda en `failed`. Consulta [Webhooks duraderos](/docs/backend/jobs#durable-webhooks).

`setTableHooks` **reemplaza** los hooks que declara la tabla `orders`. Si declara alguno, consérvalos: pasa `composeTableHooks(declared, { afterSave })`, con `composeTableHooks` de `@corabase/server/schema` y `declared` como los propios `hooks` de la tabla (`orders.config.hooks`). Consulta [Combinar conjuntos de hooks](/docs/collections/callbacks/#combining-hook-sets).

### Orden de llegada

Las entregas pueden llegar en un orden distinto al de los cambios: se envían varias a la vez, y una que falló se intenta de nuevo más tarde. Si el orden importa, compara un valor de la fila, como su `updated_at`, con el último que procesaste.

### Sin una cola de trabajos

Omite `jobQueue` —o ejecuta la aplicación donde el backend no tenga cola de trabajos— y las entregas se pondrán en cola en memoria, dentro del proceso que realizó el cambio. Esto es más sencillo y resulta suficiente para notificaciones que te puedas permitir perder:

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

Mantén el dispatcher fuera del propio archivo de la tabla. `backend/schema` es cargado por cada comando que lee el esquema —`cora db push`, `generate-sdk`, `doctor`— y un dispatcher inicializado en la parte superior del archivo se crearía en cada uno de ellos. Conéctalo donde se crea el backend, como se indicó anteriormente.

Una caída o un despliegue entre la confirmación y la entrega descartará el evento. Cada webhook tiene su propia cola, por lo que un receptor que esté caído solo retrasará sus propias entregas, nunca las de otro webhook. La cola de cada webhook almacena un máximo de 10.000 entregas en espera; mientras esté llena, cualquier entrega nueva será rechazada y reportada a `onDelivery` con `success: false`, `statusCode: 0`, `attemptNumber: 0` y `responseBody: "queue full"`, notificándolo una vez en el log del servidor. El servidor da a los webhooks creados en Studio hasta cinco segundos para terminar cuando se detiene. Un dispatcher que construyes tú lo terminas tú: llama a `await dispatcher.flush(10_000)` durante el apagado: esperará a lo que esté en cola y devolverá `false` si el tiempo límite se agota antes, ya que un receptor caído puede demorar cada una de sus entregas hasta ~36 segundos de reintentos.

### Qué recibe el receptor

Cada entrega es una petición `POST` con un cuerpo JSON y estas cabeceras:

| Cabecera | Valor |
| --- | --- |
| `X-Webhook-Id` | El `id` del webhook |
| `X-Webhook-Event` | `INSERT`, `UPDATE` o `DELETE` |
| `X-Webhook-Delivery` | Un id por entrega, el mismo en cada intento de esta |
| `X-Webhook-Attempt` | Qué número de intento es este, comenzando en `1` |
| `X-Webhook-Signature` | `sha256=` y el HMAC-SHA256 en hexadecimal del cuerpo sin procesar (raw body), firmado con el `secret` del webhook (solo si tiene uno) |

El cuerpo dice qué cambió:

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

`old_record` solo está en un `UPDATE`.

Las entregas son al menos una vez (at-least-once): un receptor que responda con demasiada lentitud, o un worker que se detenga tras el `POST`, provocará que la misma entrega llegue de nuevo. Deduplica usando `X-Webhook-Delivery`, y valida la firma sobre el cuerpo exactamente tal como llegó, antes de parsearlo:

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

export function isSignedByCorabase(rawBody: string, header: string | null, secret: string): boolean {
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
    const received = Buffer.from(header ?? "");
    return received.length === expected.length && timingSafeEqual(received, expected);
}
```

### Webhooks creados en Studio

La vista **Webhooks** de Studio hace las mismas entregas sin código. Un webhook allí nombra una tabla, o «All tables» (`*`), que significa todas tus tablas, incluidas las que declaras en `cora`. Los usuarios, las sesiones, las claves de API y las demás tablas de Corabase solo se envían a un webhook que las nombre. Dos cosas que conviene saber antes de elegir «All tables»:

- Si el receptor escribe de vuelta en tu API, cada entrega causa la siguiente. Nombra en su lugar las tablas de las que debe enterarse.
- Cada escritura lee primero la fila almacenada, para rellenar `old_record`.

Un registro o un inicio de sesión con un proveedor escribe el usuario directamente, así que no envía ningún webhook. Usa para eso los [hooks de autenticación](/docs/backend/authentication/), como `afterUserCreate`.

## Sincronización con una API externa

`afterCommit` también se ejecuta en actualizaciones y eliminaciones. En una eliminación, `values` es la fila tal como era. Pasa el conjunto como `hooks` de la tabla:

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

## Manejo de errores

`afterSaveError` se ejecuta cuando el guardado —o cualquier hook `afterSave`— lanza un error. Es un hook de notificación, no de rescate: la transacción se revierte, la fila no se guarda y **el error se vuelve a lanzar después de que finalice su ejecución**. En una petición se ejecuta una vez completado el rollback, fuera de la transacción fallida, por lo que una entrega remitida a la cola del dispatcher se conserva en lugar de revertirse con la escritura.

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

Si un fallo *no* debería costarle la escritura al usuario, no debe propagarse fuera de `afterSave`: captúralo allí o haz el trabajo en `afterCommit`.

## Próximos pasos

- **[Hooks de tabla](/docs/collections/callbacks)** — Referencia completa de hooks
- **[Receta de CMS para blog](/docs/recipes/blog-cms)** — Ejemplo completo de blog
