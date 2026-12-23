---
sourceHash: 7c1076e176b21758
title: Journalisation
sidebar_label: Journalisation
description: "Ce qu'un backend Corabase écrit dans ses logs, comment écrire vos propres lignes depuis les fonctions et les crons, et où les lire : Studio, la CLI et les agents via MCP."
---

Un backend Corabase écrit une ligne par événement sur stdout. En production (`NODE_ENV=production`, que Corabase Cloud définit), chaque ligne est un objet JSON ; en développement, c'est une ligne lisible dans le terminal. `LOG_LEVEL` (`debug`, `info`, `warn`, `error` ; `info` par défaut) fixe le niveau le plus bas qui est écrit ; voir [Configuration](/docs/getting-started/configuration/).

## La forme d'une ligne

Chaque ligne de production commence par les trois mêmes clés, suivies de ses champs :

```json
{"severity":"WARNING","message":"request","timestamp":"2026-11-24T16:19:39.685Z","component":"http","method":"GET","path":"/api/data/rooms/RCTF","route":"/api/data/:table/:id","status":404,"latencyMs":16,"requestId":"36ed94d2-…","uid":"9de7e4bd-…","errorCode":"NOT_FOUND"}
```

- `severity` vaut `DEBUG`, `INFO`, `WARNING` ou `ERROR`.
- `component` nomme la partie du runtime dont parle la ligne : `http` pour les requêtes, `cron`, `schema`, `auth`, `cors`, `boot`, `entrypoint`, `websocket`, `channelbus`, `cdc`, `security-audit` et d'autres. Les messages ne portent ni préfixe `[Tag]` ni emoji : un filtre lit donc le champ, pas le texte.
- Un champ n'écrase jamais les clés propres à la ligne : s'il s'appelle `message`, `severity` ou `timestamp`, il est écrit `data_message`, et ainsi de suite.

Quelques lignes utiles à connaître :

| Ligne | Champs |
|---|---|
| `request` (une par requête) | `method`, `path`, `route` (le motif qui a répondu), `status`, `latencyMs`, `requestId`, `uid`, `collection`, `errorCode`, `errorMessage` |
| `Corabase runtime listening on port …` | `runtimeVersion`, `builtAgainst`, `contract`, `node`, `instance`, et `deploymentId` sur Corabase Cloud |
| `Cron job "x" completed in …ms` / `failed …` | `cron`, `outcome`, `durationMs`, `manual`, `scheduledAt`, et `result` quand il est petit |
| `Loaded cron job: x (…)` | `cron`, `schedule`, `timezone` |
| Avertissements au démarrage (écart de version du driver, dérive du schéma) | les faits sous forme de champs, et `fix` : ce qu'il faut exécuter ou changer |

Une requête 5xx est consignée au niveau `ERROR`, une 4xx au niveau `WARNING` sauf si la réponse est courante (un visiteur sans session), les autres au niveau `INFO`.

## Écrire vos propres lignes

Dans une [fonction personnalisée](/docs/backend/custom-functions/), importez `logger` et passez les faits sous forme de champs, pas dans le texte :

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

Une ligne écrite pendant qu'une requête s'exécute porte le `requestId` de cette requête et le `uid` de l'appelant sans qu'on les lui passe : elle se rattache donc à la ligne de la requête. Un `console.log` n'est que du texte, sans l'un ni l'autre, et un filtre de sévérité ne le voit pas. Les valeurs dont la clé évoque un secret (`password`, `token`, `apiKey`, …) sont masquées.

Dans une [tâche cron](/docs/backend/cron-jobs/), `ctx.log` écrit dans les mêmes logs avec l'identifiant de la tâche. Un texte suivi d'un objet écrit les clés de l'objet sous forme de champs :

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

## Lire les logs

- **Studio**, *Logs* : les lignes récentes du processus en cours, en direct. Choisissez un niveau (« warn et au-dessus ») et une source, cherchez dans les messages et les valeurs des champs, et ouvrez une ligne pour voir ses champs. Une requête se lit `GET /path 404 · 16 ms`.
- **Console Corabase Cloud**, *Logs* : la sortie de chaque pod, avec le nombre de lignes par niveau, la recherche et les mêmes lignes lisibles. Des préréglages affichent un seul type de ligne à la fois : requêtes, tâches planifiées, démarrage ou le reste.
- **CLI** : `cora cloud logs --runtime` affiche chaque enregistrement sur une ligne lisible (`14:30:32.126 WARN  [boot] Driver version skew …  fix="…"`) ; `--level warn`, `--grep`, `--since`, `-f` et `--raw` sont décrits sur [la page de la CLI](/docs/cli/cloud/#logs). `cora logs` lit un processus local de la même façon.
- **Agents** : l'outil MCP `logs` de Corabase Cloud prend `level`, `grep`, `sinceTime` et `previous`, et renvoie une ligne compacte par enregistrement ; repassez-lui son `nextSinceTime` comme `sinceTime` pour reprendre la lecture là où elle s'est arrêtée.

Les logs d'un pod vivent aussi longtemps que le pod : un redéploiement en démarre un nouveau. L'historique des crons (`cora cron logs`, *Cron jobs* dans Studio) est conservé dans la base de données.
