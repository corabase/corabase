---
sourceHash: dbb5431214c4d495
title: Cola de revisión
sidebar_label: Cola de revisión
description: Deja que los agentes propongan inserciones, actualizaciones y eliminaciones mientras las personas las aprueban en el panel de administración, con @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` pone a una persona entre un agente y tus datos. El agente propone un cambio. Nada de la tabla se mueve hasta que alguien que revisa esa tabla lo aprueba en el panel de administración.

Es un plugin, fuera de los paquetes principales, con tres puntos de entrada:

| Entrada | La carga | Qué contiene |
|---|---|---|
| `@corabase/plugin-review/config` | los archivos de tabla, la función, el panel | Los tipos de configuración, `reviewRls()`, las comprobaciones de la configuración |
| `@corabase/plugin-review/server` | el backend | `reviewFunction()`: proponer, listar, aprobar, rechazar. `reviewTools()`: lo mismo por MCP |
| `@corabase/plugin-review` | el panel de administración | `useReviewPlugin()`: la cola de revisión |

Hay dos maneras de revisar una tabla.

- **Tabla de espera.** Una propuesta se registra en `cora.staged_changes`, junto a la tabla. La fila no se toca hasta que un revisor aprueba, y la aprobación ejecuta la escritura bajo la seguridad a nivel de fila del propio revisor.
- **Campo de estado.** La fila lleva su propio estado de revisión en una columna como `status`. Un rol de agente solo puede escribir filas en el estado pendiente, lo que Postgres impone con una política restrictiva. Un revisor aprueba poniendo la columna en el valor aprobado.

## Declarar la revisión una sola vez

El servidor y el panel de administración leen el mismo objeto, así que mantenlo en un solo archivo. Sus claves son los slugs de las tablas:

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

El rol `admin` siempre revisa. Los `agentRoles` de una revisión con tabla de espera son los roles que pueden proponer además de los revisores. Si lo omites, puede hacerlo cualquiera que haya iniciado sesión. Los `agentRoles` de una revisión con campo de estado son los roles limitados a `pendingValue`. Si lo omites, lo está todo el que llama y no es revisor.

## Tabla de espera: registrar la función

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

El nombre del archivo es el nombre de la función, así que sus rutas responden bajo `/api/functions/review`. [Funciones personalizadas](/docs/backend/custom-functions) explica cómo se cargan las funciones. Define `functionName` en la configuración si la registras con otro nombre.

Quién llega a las filas lo sigue decidiendo el `rls` de la tabla. El agente tiene que poder leer una fila para proponer un cambio en ella, y el revisor tiene que poder leerla y escribirla. Con `rls: "admin-only"` el agente recibe un `404` y solo los administradores pueden aprobar:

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

| Ruta | Qué hace |
|---|---|
| `POST /changes` | Propone `{ collection, operation, recordId?, data?, reason? }`. `operation` es `insert`, `update` o `delete`. Responde `201` con el cambio pendiente |
| `GET /changes?collection=&status=` | Los cambios que revisa quien llama, y sus propias propuestas |
| `GET /changes/count?collection=&status=` | Cuántos hay |
| `POST /changes/:id/approve` | Aplica un cambio. `{ note }` es opcional |
| `POST /changes/:id/reject` | Rechaza un cambio. `{ note }` es opcional |
| `POST /changes/batch` | `{ action, ids, note? }`: una aprobación aplica todos los cambios en una sola transacción, o ninguno |

`cora.staged_changes` se crea con el primer uso. El rol de base de datos de los usuarios finales no tiene ningún permiso sobre ella, así que las propuestas se leen y se deciden solo a través del plugin.

Un backend con [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) no crea nada, y responde `503 REVIEW_STORE_MISSING` hasta que la tabla esté ahí. Créala con el rol propietario del esquema `cora`, y deja que el rol del backend haga select, insert y update en ella:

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

### Dar al agente una clave que solo puede proponer

`data:stage` permite a una credencial proponer cambios y nada más. Las escrituras por REST, bulk, batch, tiempo real y MCP necesitan `data:write` o `data:delete`, así que una clave sin ellos se rechaza en cada una con `403 SCOPE_MISSING`. Limítalo a una tabla como se limita cualquier scope de datos. `ADMIN_TOKEN` es el token de acceso de un administrador:

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

La clave puede leer también el esquema de sus tablas (sus columnas, tipos y relaciones), que necesita para proponer. Las filas requieren `data:read`.

El agente propone con la clave que recibió:

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

No añadas `functions:invoke`: la función de revisión acepta `data:stage` por sí solo, y `functions:invoke` permitiría que la clave llamara a tus otras funciones, que pueden hacer todo lo que haga su código.

### Dejar que un asistente proponga por MCP

`reviewTools()` añade `propose_change` y `list_proposed_changes` a [`/mcp`](/docs/ai/remote-mcp), y `list_review_queue`, [más abajo](#leer-la-cola-en-la-aplicación-de-un-asistente):

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Proponer, y listar lo que se propuso, necesitan `data:stage`. El endpoint ofrece entonces ese scope en su página de consentimiento, y un cliente que no nombra ningún scope recibe `data:read data:stage`: puede leer y proponer, y nunca se le muestran las herramientas que escriben. Un asistente queda registrado como él mismo, así que la persona para la que trabaja puede aprobar lo que propuso.

### Leer la cola en la aplicación de un asistente

`show_table` abre una tabla dentro de la conversación, en un cliente que renderiza MCP Apps. Si tu proyecto construye su propio panel de administración, el botón **Review queue (N)** está también ahí, y abre la cola para leerla: los mismos cambios, motivos y diferencias que el panel muestra a esa persona. Lee a través de `list_review_queue`, que necesita `data:read` sobre la tabla. El asistente también puede llamarla, para decir qué está esperando.

Ahí nadie aprueba ni rechaza. La vista usa la propia conexión del asistente, así que el servidor no podría distinguir tu clic del asistente aprobando lo que él mismo propuso. En su lugar, la cola enlaza al panel de administración, en `FRONTEND_URL`. Si tu panel está en otro sitio, di dónde:

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

Sin ninguna de las dos cosas, la cola dice que se decida en el panel de administración y no muestra ningún enlace. El botón no aparece donde el servidor conectado no tiene `list_review_queue`.

### Qué se comprueba, y cuándo

Una propuesta está sujeta a las reglas de una escritura por REST: columnas privadas, de solo lectura y generadas, `access.write`, validación de columnas y operaciones de campo. Se juzga con los roles de quien propone cuando se hace, y con los del revisor cuando se aprueba. Un `$ref`, que nombra una operación anterior de un batch, se rechaza.

Una inserción puede indicar el id de su fila en `recordId`, en `data` o en ambos. La fila se escribe con ese id. Dos ids distintos responden `400 RECORD_ID_MISMATCH`.

Una aprobación es una escritura del revisor. Se ejecuta bajo su seguridad a nivel de fila, y los hooks de la tabla se ejecutan con el revisor como quien llama. Un revisor que no puede escribir la fila no puede aprobar el cambio, y este sigue pendiente.

| Respuesta | Cuándo |
|---|---|
| `409 STALE_CHANGE` | La fila ya no contiene lo que vio quien propuso. Se comparan todas las columnas, y los enlaces de cada relación que el cambio establece, tal como los lee el servidor. La cola marca un cambio así con lo que cambió, y solo se puede rechazar |
| `409 ALREADY_DECIDED` | El cambio ya estaba decidido. Dos aprobaciones a la vez lo aplican una sola vez |
| `403 HUMAN_REVIEW_REQUIRED` | Una clave de API intentó decidir. Permítelo con `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | Quien llama propuso el cambio. Permítelo con `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | El cambio establece una columna que el revisor no puede leer, o sustituye enlaces a filas que no puede leer |
| `429 TOO_MANY_PENDING` | Quien propone ya tiene 200 cambios en espera. Pon otro límite con `maxPendingPerProposer` |
| `404` | El revisor no puede leer la fila de la que trata el cambio |

Los revisores ven lo que su propia seguridad a nivel de fila les deja leer. En una tabla con un [tenant](/docs/collections/tenancy), una propuesta pertenece al tenant de quien la hizo, y solo la ven los revisores de ese tenant y los administradores. Un cambio cuya fila se ha eliminado después se muestra a los administradores.

Una inserción propuesta aún no tiene una fila que leer, así que el `rls` de la tabla se juzga con los valores que propone. Una inserción se muestra solo a los administradores cuando eso no se puede decidir: una regla en SQL en bruto, una regla que mira en otra tabla, una regla sobre una columna que la propuesta omite, o políticas que se mantienen fuera de Corabase.

Un revisor puede rechazar su propia propuesta. Quien solo propone no puede retirar una.

Una columna que rellena un hook o un valor por defecto, como "creado por", contiene al revisor, porque fue quien hizo la escritura. Quien propuso queda guardado en el cambio, en `cora.staged_changes`.

Dos fallos dejan la cola y la fila en desacuerdo:

- Si el servidor se detiene entre marcar un cambio como aprobado y escribir la fila, el cambio queda aprobado y la fila no cambia.
- Si la conexión con la base de datos se cae mientras se confirma la escritura, el cambio vuelve a la cola aunque la fila se escribió. Una actualización o una eliminación queda entonces marcada como desactualizada. Una inserción que no nombra ningún `recordId` no, así que busca la fila antes de aprobarla de nuevo.

## Campo de estado: añadir la política

`reviewRls()` construye la política restrictiva. Extiéndela dentro del `rls` de la tabla, después de las reglas que permiten escribir al agente:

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

Un rol de agente puede entonces insertar una fila solo como `draft`, y actualizar una fila solo mientras es `draft` y sigue siendo `draft`. Postgres rechaza cualquier otra cosa, por la API o por cualquier otra vía de entrada con el rol de usuario. El contexto de confianza del servidor, el rol `admin` y los roles de revisor pasan sin cambios.

## Añadir la cola al panel de administración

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

Cada tabla revisada recibe un botón **Review queue (N)** junto a su selector de vistas. Abre la cola:

- un cambio en espera muestra si inserta, actualiza o elimina, quién lo propuso, el motivo que dio y una comparación campo por campo, con el valor antiguo tachado y el nuevo al lado;
- una fila con campo de estado muestra sus campos, y Approve y Reject establecen su estado.

| Tecla | Qué hace |
|---|---|
| `j` / `k` | Siguiente, anterior |
| `a` | Aprobar |
| `r` | Rechazar |
| Espacio | Añade la entrada a una selección, que los botones de abajo deciden en un solo batch |

Una nota escrita abajo se guarda con la decisión.

La cola muestra 100 entradas a la vez, tantas como puede decidir un batch, con flechas para ver el resto. Un valor de más de 240 caracteres aparece recortado, con un botón que lo muestra entero.

La función comprueba la configuración contra las tablas del backend en su primera petición, y responde `500 REVIEW_CONFIG_INVALID` nombrando cada problema: una columna que no existe o que no contiene texto, o un valor fuera de su enum.
