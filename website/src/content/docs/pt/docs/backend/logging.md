---
sourceHash: 7c1076e176b21758
title: Logs
sidebar_label: Logs
description: "O que um backend Corabase escreve no log, como escrever as suas próprias linhas a partir de funções e crons, e onde lê-las: Studio, CLI e agentes via MCP."
---

Um backend Corabase escreve uma linha por evento no stdout. Em produção (`NODE_ENV=production`, que o Corabase Cloud define), cada linha é um objeto JSON; em desenvolvimento, é uma linha legível no terminal. `LOG_LEVEL` (`debug`, `info`, `warn`, `error`; padrão `info`) define o nível mais baixo que é escrito; veja [Configuração](/docs/getting-started/configuration/).

## O formato de uma linha

Toda linha de produção começa com as mesmas três chaves, seguidas dos seus campos:

```json
{"severity":"WARNING","message":"request","timestamp":"2026-11-24T16:19:39.685Z","component":"http","method":"GET","path":"/api/data/rooms/RCTF","route":"/api/data/:table/:id","status":404,"latencyMs":16,"requestId":"36ed94d2-…","uid":"9de7e4bd-…","errorCode":"NOT_FOUND"}
```

- `severity` é `DEBUG`, `INFO`, `WARNING` ou `ERROR`.
- `component` diz de que parte do runtime a linha trata: `http` para as requisições, `cron`, `schema`, `auth`, `cors`, `boot`, `entrypoint`, `websocket`, `channelbus`, `cdc`, `security-audit` e outras. As mensagens não têm prefixo `[Tag]` nem emoji, então um filtro lê o campo, não o texto.
- Um campo nunca sobrescreve as chaves da própria linha: um chamado `message`, `severity` ou `timestamp` é escrito como `data_message`, e assim por diante.

Algumas linhas que vale a pena conhecer:

| Linha | Campos |
|---|---|
| `request` (uma por requisição) | `method`, `path`, `route` (o padrão que respondeu), `status`, `latencyMs`, `requestId`, `uid`, `collection`, `errorCode`, `errorMessage` |
| `Corabase runtime listening on port …` | `runtimeVersion`, `builtAgainst`, `contract`, `node`, `instance`, e `deploymentId` no Corabase Cloud |
| `Cron job "x" completed in …ms` / `failed …` | `cron`, `outcome`, `durationMs`, `manual`, `scheduledAt`, e `result` quando é pequeno |
| `Loaded cron job: x (…)` | `cron`, `schedule`, `timezone` |
| Avisos de inicialização (versão do driver defasada, schema em descompasso) | os fatos como campos, e `fix`: o que executar ou mudar |

Uma requisição 5xx é registrada como `ERROR`, uma 4xx como `WARNING`, a menos que a resposta seja rotineira (um visitante sem sessão), e o restante como `INFO`.

## Escrevendo as suas próprias linhas

Em uma [função customizada](/docs/backend/custom-functions/), importe `logger` e passe os fatos como campos, não dentro do texto:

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

Uma linha escrita durante uma requisição leva o `requestId` dela e o `uid` do chamador sem que você precise passá-los, então ela pode ser ligada à linha da própria requisição. Um `console.log` é texto puro sem nenhum dos dois, e um filtro por severidade não o enxerga. Valores em chaves que parecem segredos (`password`, `token`, `apiKey`, …) são ocultados.

Em um [cron job](/docs/backend/cron-jobs/), `ctx.log` escreve no mesmo log com o id do job. Um texto seguido de um objeto escreve as chaves do objeto como campos:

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

## Lendo o log

- **Studio**, *Logs*: as linhas recentes do processo em execução, ao vivo. Escolha um nível ("warn and above") e uma origem, busque em mensagens e valores de campos, e abra uma linha para ver os campos dela. Uma requisição aparece como `GET /path 404 · 16 ms`.
- **Console do Corabase Cloud**, *Logs*: a saída de todos os pods, com contagem por nível, busca e as mesmas linhas legíveis. Os filtros prontos mostram um tipo de linha por vez: requisições, jobs agendados, inicialização ou o restante.
- **CLI**: `cora cloud logs --runtime` imprime cada registro como uma linha legível (`14:30:32.126 WARN  [boot] Driver version skew …  fix="…"`); `--level warn`, `--grep`, `--since`, `-f` e `--raw` estão na [página da CLI](/docs/cli/cloud/#logs). `cora logs` lê um processo local do mesmo jeito.
- **Agentes**: a ferramenta `logs` do MCP do Corabase Cloud aceita `level`, `grep`, `sinceTime` e `previous`, e retorna uma linha compacta por registro; passe o `nextSinceTime` dela de volta como `sinceTime` para continuar lendo de onde parou.

O log de um pod dura tanto quanto o pod: um novo deploy começa outro. O histórico de cron (`cora cron logs`, *Cron jobs* no Studio) fica guardado no banco de dados.
