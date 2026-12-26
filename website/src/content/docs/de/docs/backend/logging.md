---
sourceHash: 7c1076e176b21758
title: Logging
sidebar_label: Logging
description: "Was ein Corabase-Backend in sein Log schreibt, wie Sie aus Funktionen und Crons eigene Zeilen schreiben und wo Sie sie lesen: in Studio, über die CLI und mit Agents über MCP."
---

Ein Corabase-Backend schreibt pro Ereignis eine Zeile auf stdout. In der Produktion (`NODE_ENV=production`, was Corabase Cloud setzt) ist jede Zeile ein JSON-Objekt; in der Entwicklung ist es eine lesbare Zeile im Terminal. `LOG_LEVEL` (`debug`, `info`, `warn`, `error`; Standard `info`) legt die niedrigste Stufe fest, die geschrieben wird; siehe [Konfiguration](/docs/getting-started/configuration/).

## Der Aufbau einer Zeile

Jede Zeile in der Produktion beginnt mit denselben drei Schlüsseln, danach folgen ihre Felder:

```json
{"severity":"WARNING","message":"request","timestamp":"2026-11-24T16:19:39.685Z","component":"http","method":"GET","path":"/api/data/rooms/RCTF","route":"/api/data/:table/:id","status":404,"latencyMs":16,"requestId":"36ed94d2-…","uid":"9de7e4bd-…","errorCode":"NOT_FOUND"}
```

- `severity` ist `DEBUG`, `INFO`, `WARNING` oder `ERROR`.
- `component` nennt den Teil der Runtime, um den es in der Zeile geht: `http` für Anfragen, `cron`, `schema`, `auth`, `cors`, `boot`, `entrypoint`, `websocket`, `channelbus`, `cdc`, `security-audit` und andere. Meldungen enthalten weder ein Präfix wie `[Tag]` noch Emojis, ein Filter liest also das Feld und nicht den Text.
- Ein Feld überschreibt nie die eigenen Schlüssel der Zeile: Eines namens `message`, `severity` oder `timestamp` wird als `data_message` usw. geschrieben.

Einige Zeilen, die man kennen sollte:

| Zeile | Felder |
|---|---|
| `request` (eine pro Anfrage) | `method`, `path`, `route` (das Muster, das geantwortet hat), `status`, `latencyMs`, `requestId`, `uid`, `collection`, `errorCode`, `errorMessage` |
| `Corabase runtime listening on port …` | `runtimeVersion`, `builtAgainst`, `contract`, `node`, `instance` und auf Corabase Cloud `deploymentId` |
| `Cron job "x" completed in …ms` / `failed …` | `cron`, `outcome`, `durationMs`, `manual`, `scheduledAt` und `result`, wenn es klein ist |
| `Loaded cron job: x (…)` | `cron`, `schedule`, `timezone` |
| Boot-Warnungen (abweichende Treiberversion, Schema-Drift) | die Fakten als Felder und `fix`: was auszuführen oder zu ändern ist |

Eine Anfrage mit 5xx wird mit `ERROR` geloggt, eine mit 4xx mit `WARNING`, sofern die Antwort nicht alltäglich ist (ein Besucher ohne Sitzung), der Rest mit `INFO`.

## Eigene Zeilen schreiben

Importieren Sie in einer [eigenen Funktion](/docs/backend/custom-functions/) `logger`, und übergeben Sie die Fakten als Felder, nicht im Text:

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

Eine Zeile, die während einer Anfrage geschrieben wird, trägt deren `requestId` und die `uid` des Aufrufers, ohne dass Sie sie übergeben, und lässt sich so der eigenen Zeile der Anfrage zuordnen. Ein `console.log` ist reiner Text ohne beides, und ein Filter nach Schweregrad sieht es nicht. Werte unter Schlüsseln, die nach einem Geheimnis aussehen (`password`, `token`, `apiKey`, …), werden unkenntlich gemacht.

In einem [Cron-Job](/docs/backend/cron-jobs/) schreibt `ctx.log` in dasselbe Log, mit der ID des Jobs. Folgt auf den Text ein Objekt, werden dessen Schlüssel als Felder geschrieben:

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

## Das Log lesen

- **Studio**, *Logs*: die letzten Zeilen des laufenden Prozesses, live. Wählen Sie eine Stufe („Warnung und höher“) und eine Quelle, durchsuchen Sie Meldungen und Feldwerte, und öffnen Sie eine Zeile, um ihre Felder zu sehen. Eine Anfrage liest sich als `GET /path 404 · 16 ms`.
- **Konsole von Corabase Cloud**, *Logs*: die Ausgabe jedes Pods, mit der Anzahl je Stufe, Suche und denselben lesbaren Zeilen. Voreinstellungen zeigen jeweils eine Art von Zeilen: Anfragen, geplante Jobs, den Start oder den Rest.
- **CLI**: `cora cloud logs --runtime` gibt jeden Eintrag als eine lesbare Zeile aus (`14:30:32.126 WARN  [boot] Driver version skew …  fix="…"`); `--level warn`, `--grep`, `--since`, `-f` und `--raw` stehen auf [der CLI-Seite](/docs/cli/cloud/#logs). `cora logs` liest einen einzelnen lokalen Prozess auf dieselbe Weise.
- **Agents**: Das MCP-Tool `logs` von Corabase Cloud nimmt `level`, `grep`, `sinceTime` und `previous` entgegen und gibt pro Eintrag eine kompakte Zeile zurück; übergeben Sie sein `nextSinceTime` wieder als `sinceTime`, um dort weiterzulesen, wo es aufgehört hat.

Das Log eines Pods lebt so lange wie der Pod: Ein erneutes Deployment startet einen neuen. Der Cron-Verlauf (`cora cron logs`, *Geplante Jobs* in Studio) wird in der Datenbank aufbewahrt.
