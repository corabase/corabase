---
sourceHash: 7c1076e176b21758
title: Logs
sidebar_label: Logs
description: "Qué escribe un backend de Corabase en su log, cómo escribir tus propias líneas desde funciones y crons, y dónde leerlas: Studio, la CLI y los agentes mediante MCP."
---

Un backend de Corabase escribe en stdout una línea por evento. En producción (`NODE_ENV=production`, que Corabase Cloud define) cada línea es un objeto JSON; en desarrollo es una línea legible en la terminal. `LOG_LEVEL` (`debug`, `info`, `warn`, `error`; por defecto `info`) fija el nivel más bajo que se escribe; consulta [Configuración](/docs/getting-started/configuration/).

## La forma de una línea

Toda línea de producción empieza con las mismas tres claves, seguidas de sus campos:

```json
{"severity":"WARNING","message":"request","timestamp":"2026-11-24T16:19:39.685Z","component":"http","method":"GET","path":"/api/data/rooms/RCTF","route":"/api/data/:table/:id","status":404,"latencyMs":16,"requestId":"36ed94d2-…","uid":"9de7e4bd-…","errorCode":"NOT_FOUND"}
```

- `severity` es `DEBUG`, `INFO`, `WARNING` o `ERROR`.
- `component` nombra la parte del runtime de la que trata la línea: `http` para las peticiones, `cron`, `schema`, `auth`, `cors`, `boot`, `entrypoint`, `websocket`, `channelbus`, `cdc`, `security-audit` y otras. Los mensajes no llevan ningún prefijo `[Tag]` ni emojis, así que un filtro lee el campo, no el texto.
- Un campo nunca sobrescribe las claves propias de la línea: uno que se llame `message`, `severity` o `timestamp` se escribe como `data_message`, y así sucesivamente.

Algunas líneas que conviene conocer:

| Línea | Campos |
|---|---|
| `request` (una por petición) | `method`, `path`, `route` (el patrón que respondió), `status`, `latencyMs`, `requestId`, `uid`, `collection`, `errorCode`, `errorMessage` |
| `Corabase runtime listening on port …` | `runtimeVersion`, `builtAgainst`, `contract`, `node`, `instance`, y `deploymentId` en Corabase Cloud |
| `Cron job "x" completed in …ms` / `failed …` | `cron`, `outcome`, `durationMs`, `manual`, `scheduledAt`, y `result` cuando es pequeño |
| `Loaded cron job: x (…)` | `cron`, `schedule`, `timezone` |
| Advertencias de arranque (desfase de versión del driver, desajuste del esquema) | los hechos como campos, y `fix`: qué ejecutar o cambiar |

Una petición 5xx se registra con `ERROR`, una 4xx con `WARNING` salvo que la respuesta sea rutinaria (un visitante sin sesión), y el resto con `INFO`.

## Escribir tus propias líneas

En una [función personalizada](/docs/backend/custom-functions/), importa `logger` y pasa los hechos como campos, no dentro del texto:

```typescript
// backend/functions/charge.ts
import { defineFunction, logger } from "@corabase/server/functions";

export default defineFunction((app) => {
    app.post("/", async (c) => {
        logger.info("charged", { component: "billing", orderId: "o_42", amountCents: 1999 });
        return c.json({ ok: true });
    });
});
```

Una línea escrita mientras se ejecuta una petición lleva el `requestId` de esa petición y el `uid` de quien llama sin que se los pases, así que se puede relacionar con la línea de la propia petición. Un `console.log` es texto plano sin ninguno de los dos, y un filtro por severidad no puede verlo. Los valores bajo claves que parecen secretas (`password`, `token`, `apiKey`, …) se ocultan.

En un [cron job](/docs/backend/cron-jobs/), `ctx.log` escribe en el mismo log con el id del job. Un texto seguido de un objeto escribe las claves del objeto como campos:

```typescript
// backend/crons/score.ts
import { defineCron } from "@corabase/server";

export default defineCron({
    schedule: "0 * * * *",
    async handler(ctx) {
        ctx.log("scored", { leads: 3 });
        return { leads: 3 };
    },
});
```

## Leer el log

- **Studio**, *Logs*: las líneas recientes del proceso en marcha, en vivo. Elige un nivel ("warn and above") y un origen, busca en los mensajes y en los valores de los campos, y abre una línea para ver sus campos. Una petición se lee como `GET /path 404 · 16 ms`.
- **Consola de Corabase Cloud**, *Logs*: la salida de todos los pods, con recuentos por nivel, búsqueda y las mismas filas legibles. Los filtros predefinidos muestran un tipo de línea cada vez: peticiones, trabajos programados, arranque o el resto.
- **CLI**: `cora cloud logs --runtime` imprime cada registro como una línea legible (`14:30:32.126 WARN  [boot] Driver version skew …  fix="…"`); `--level warn`, `--grep`, `--since`, `-f` y `--raw` están en [la página de la CLI](/docs/cli/cloud/#logs). `cora logs` lee del mismo modo un proceso local.
- **Agentes**: la herramienta `logs` del MCP de Corabase Cloud acepta `level`, `grep`, `sinceTime` y `previous`, y devuelve una línea compacta por registro; pásale su `nextSinceTime` como `sinceTime` para seguir leyendo desde donde se detuvo.

El log de un pod vive lo mismo que el pod: un nuevo despliegue empieza uno nuevo. El historial de cron (`cora cron logs`, *Cron jobs* en Studio) se guarda en la base de datos.
