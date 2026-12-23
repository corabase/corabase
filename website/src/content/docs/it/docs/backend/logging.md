---
sourceHash: 7c1076e176b21758
title: Log
sidebar_label: Log
description: "Cosa scrive un backend Corabase nei suoi log, come scrivere righe tue da funzioni e cron, e dove leggerle: Studio, la CLI e gli agenti tramite MCP."
---

Un backend Corabase scrive su stdout una riga per ogni evento. In produzione (`NODE_ENV=production`, impostato da Corabase Cloud) ogni riga è un oggetto JSON; in sviluppo è una riga leggibile nel terminale. `LOG_LEVEL` (`debug`, `info`, `warn`, `error`; predefinito `info`) stabilisce il livello più basso che viene scritto; vedi [Configurazione](/docs/getting-started/configuration/).

## La forma di una riga

Ogni riga di produzione inizia con le stesse tre chiavi, seguite dai suoi campi:

```json
{"severity":"WARNING","message":"request","timestamp":"2026-11-24T16:19:39.685Z","component":"http","method":"GET","path":"/api/data/rooms/RCTF","route":"/api/data/:table/:id","status":404,"latencyMs":16,"requestId":"36ed94d2-…","uid":"9de7e4bd-…","errorCode":"NOT_FOUND"}
```

- `severity` è `DEBUG`, `INFO`, `WARNING` o `ERROR`.
- `component` indica la parte del runtime di cui parla la riga: `http` per le richieste, `cron`, `schema`, `auth`, `cors`, `boot`, `entrypoint`, `websocket`, `channelbus`, `cdc`, `security-audit` e altre. I messaggi non hanno prefissi `[Tag]` né emoji, quindi un filtro legge il campo, non il testo.
- Un campo non sovrascrive mai le chiavi proprie della riga: uno chiamato `message`, `severity` o `timestamp` viene scritto come `data_message` e così via.

Alcune righe utili da conoscere:

| Riga | Campi |
|---|---|
| `request` (una per richiesta) | `method`, `path`, `route` (il pattern che ha risposto), `status`, `latencyMs`, `requestId`, `uid`, `collection`, `errorCode`, `errorMessage` |
| `Corabase runtime listening on port …` | `runtimeVersion`, `builtAgainst`, `contract`, `node`, `instance`, e `deploymentId` su Corabase Cloud |
| `Cron job "x" completed in …ms` / `failed …` | `cron`, `outcome`, `durationMs`, `manual`, `scheduledAt`, e `result` quando è piccolo |
| `Loaded cron job: x (…)` | `cron`, `schedule`, `timezone` |
| Avvisi all'avvio (disallineamento di versione del driver, schema non allineato) | i fatti come campi, e `fix`: cosa eseguire o cambiare |

Una richiesta 5xx viene registrata a livello `ERROR`, una 4xx a `WARNING` a meno che la risposta sia di routine (un visitatore senza sessione), le altre a `INFO`.

## Scrivere righe tue

In una [custom function](/docs/backend/custom-functions/), importa `logger` e passa i fatti come campi, non dentro il testo:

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

Una riga scritta mentre è in corso una richiesta porta il `requestId` di quella richiesta e lo `uid` del chiamante senza che tu li passi, quindi si collega alla riga della richiesta stessa. Un `console.log` è testo semplice, senza nessuno dei due, e un filtro per gravità non lo vede. I valori con chiavi che sembrano segrete (`password`, `token`, `apiKey`, …) vengono oscurati.

In un [cron job](/docs/backend/cron-jobs/), `ctx.log` scrive nello stesso log con l'id del job. Un testo seguito da un oggetto scrive le chiavi dell'oggetto come campi:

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

## Leggere i log

- **Studio**, *Logs*: le righe recenti del processo in esecuzione, dal vivo. Scegli un livello ("warn e superiori") e una sorgente, cerca nei messaggi e nei valori dei campi, e apri una riga per vederne i campi. Una richiesta si legge come `GET /path 404 · 16 ms`.
- **Console di Corabase Cloud**, *Logs*: l'output di ogni pod, con il conteggio per livello, la ricerca e le stesse righe leggibili. I filtri predefiniti mostrano un solo tipo di riga alla volta: richieste, job pianificati, avvio o il resto.
- **CLI**: `cora cloud logs --runtime` stampa ogni record come una riga leggibile (`14:30:32.126 WARN  [boot] Driver version skew …  fix="…"`); `--level warn`, `--grep`, `--since`, `-f` e `--raw` sono nella [pagina della CLI](/docs/cli/cloud/#logs). `cora logs` legge allo stesso modo un singolo processo locale.
- **Agenti**: il tool MCP `logs` di Corabase Cloud accetta `level`, `grep`, `sinceTime` e `previous`, e restituisce una riga compatta per record; ripassagli il suo `nextSinceTime` come `sinceTime` per riprendere la lettura da dove si era fermata.

Il log di un pod vive quanto il pod: un nuovo deploy ne avvia uno nuovo. La cronologia dei cron (`cora cron logs`, *Cron jobs* in Studio) è conservata nel database.
