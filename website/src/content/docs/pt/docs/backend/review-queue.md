---
sourceHash: dbb5431214c4d495
title: Fila de revisão
sidebar_label: Fila de revisão
description: Deixe que agentes proponham inserções, atualizações e exclusões enquanto pessoas as aprovam no painel administrativo, com @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` coloca uma pessoa entre um agente e os seus dados. O agente propõe uma alteração. Nada na tabela muda até que alguém que revisa essa tabela a aprove no painel administrativo.

É um plugin, fora dos pacotes principais, com três pontos de entrada:

| Entrada | Carregada por | O que contém |
|---|---|---|
| `@corabase/plugin-review/config` | arquivos de tabela, a função, o painel | Os tipos de configuração, `reviewRls()`, as verificações da configuração |
| `@corabase/plugin-review/server` | o backend | `reviewFunction()`: propor, listar, aprovar, rejeitar. `reviewTools()`: o mesmo via MCP |
| `@corabase/plugin-review` | o painel administrativo | `useReviewPlugin()`: a fila de revisão |

Há duas formas de revisar uma tabela.

- **Tabela de espera.** Uma proposta é registrada em `cora.staged_changes`, ao lado da tabela. A linha não é tocada até que um revisor aprove, e a aprovação executa a escrita sob a segurança em nível de linha do próprio revisor.
- **Campo de estado.** A linha traz o próprio estado de revisão em uma coluna como `status`. Uma role de agente só pode escrever linhas no estado pendente, o que o Postgres impõe com uma política restritiva. Um revisor aprova colocando na coluna o valor aprovado.

## Declare a revisão uma vez

O servidor e o painel administrativo leem o mesmo objeto, então mantenha-o em um só arquivo. As chaves dele são os slugs das tabelas:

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

A role `admin` sempre revisa. Os `agentRoles` de uma revisão com tabela de espera são as roles que podem propor além dos revisores. Deixe-o de fora, e qualquer chamador autenticado pode. Os `agentRoles` de uma revisão com campo de estado são as roles presas a `pendingValue`. Deixe-o de fora, e todo chamador que não é revisor fica preso a ele.

## Tabela de espera: registre a função

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

O nome do arquivo é o nome da função, então as rotas dela respondem em `/api/functions/review`. [Funções customizadas](/docs/backend/custom-functions) explica como as funções são carregadas. Defina `functionName` na configuração se você a registrar com outro nome.

Quem alcança as linhas continua sendo decidido pelo `rls` da tabela. O agente precisa poder ler uma linha para propor uma alteração nela, e o revisor precisa poder lê-la e gravá-la. Com `rls: "admin-only"`, o agente recebe `404` e só administradores podem aprovar:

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

| Rota | O que faz |
|---|---|
| `POST /changes` | Propõe `{ collection, operation, recordId?, data?, reason? }`. `operation` é `insert`, `update` ou `delete`. Responde `201` com a alteração pendente |
| `GET /changes?collection=&status=` | As alterações que o chamador revisa, e as propostas do próprio chamador |
| `GET /changes/count?collection=&status=` | Quantas existem |
| `POST /changes/:id/approve` | Aplica uma alteração. `{ note }` é opcional |
| `POST /changes/:id/reject` | Rejeita uma alteração. `{ note }` é opcional |
| `POST /changes/batch` | `{ action, ids, note? }`: uma aprovação aplica todas as alterações em uma única transação, ou nenhuma delas |

`cora.staged_changes` é criada no primeiro uso. A role de banco de dados dos usuários finais não tem nenhum privilégio nela, então as propostas são lidas e decididas somente pelo plugin.

Um backend com [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) não cria nada, e responde `503 REVIEW_STORE_MISSING` até que a tabela exista. Crie-a com a role dona do schema `cora`, e deixe a role do backend fazer select, insert e update nela:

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

### Dê ao agente uma chave que só pode propor

`data:stage` permite que uma credencial proponha alterações e nada mais. Escritas via REST, bulk, batch, tempo real e MCP precisam de `data:write` ou `data:delete`, então uma chave sem eles é recusada em cada uma com `403 SCOPE_MISSING`. Restrinja-o a uma tabela como se restringe qualquer escopo de dados. `ADMIN_TOKEN` é o token de acesso de um administrador:

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

A chave também pode ler o schema das suas tabelas (as colunas, os tipos e as relações), de que precisa para propor. As linhas exigem `data:read`.

O agente propõe com a chave que recebeu:

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

Não adicione `functions:invoke`: a função de revisão aceita `data:stage` por si só, e `functions:invoke` deixaria a chave chamar as suas outras funções, que podem fazer tudo o que o código delas faz.

### Deixe um assistente propor via MCP

`reviewTools()` adiciona `propose_change` e `list_proposed_changes` ao [`/mcp`](/docs/ai/remote-mcp), e `list_review_queue`, [abaixo](#leia-a-fila-no-aplicativo-de-um-assistente):

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Propor, e listar o que foi proposto, precisam de `data:stage`. O endpoint passa então a oferecer esse escopo na página de consentimento, e um cliente que não nomeia nenhum escopo recebe `data:read data:stage`: ele pode ler e propor, e nunca vê as ferramentas que escrevem. Um assistente é registrado como ele mesmo, então a pessoa para quem ele trabalha pode aprovar o que ele propôs.

### Leia a fila no aplicativo de um assistente

`show_table` abre uma tabela dentro da conversa, em um cliente que renderiza MCP Apps. Se o seu projeto compila o próprio painel administrativo, o botão **Review queue (N)** também está lá, e abre a fila para leitura: as mesmas alterações, motivos e diferenças que o painel mostra a essa pessoa. Ele lê por meio de `list_review_queue`, que precisa de `data:read` na tabela. O assistente também pode chamá-la, para dizer o que está esperando.

Ninguém aprova nem rejeita ali. A visualização usa a conexão do próprio assistente, então o servidor não conseguiria distinguir o seu clique do assistente aprovando o que ele mesmo propôs. Em vez disso, a fila traz um link para o painel administrativo, em `FRONTEND_URL`. Se o seu painel fica em outro lugar, diga onde:

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

Sem nenhum dos dois, a fila diz para decidir no painel administrativo e não mostra link. O botão não aparece onde o servidor conectado não tem `list_review_queue`.

### O que é verificado, e quando

Uma proposta segue as mesmas regras de uma escrita via REST: colunas privadas, somente leitura e geradas, `access.write`, validação de colunas e operações de campo. Ela é julgada com as roles de quem propõe quando é feita, e com as do revisor quando é aprovada. Um `$ref`, que nomeia uma operação anterior de um batch, é recusado.

Uma inserção pode informar o id da linha em `recordId`, em `data` ou nos dois. A linha é escrita com esse id. Dois ids diferentes respondem `400 RECORD_ID_MISMATCH`.

Uma aprovação é uma escrita do revisor. Ela roda sob a segurança em nível de linha dele, e os hooks da tabela são executados com o revisor como chamador. Um revisor que não pode escrever a linha não pode aprovar a alteração, e ela continua pendente.

| Resposta | Quando |
|---|---|
| `409 STALE_CHANGE` | A linha não contém mais o que quem propôs viu. Todas as colunas são comparadas, e os vínculos de cada relação que a alteração define, como o servidor os lê. A fila marca uma alteração assim com o que mudou, e ela só pode ser rejeitada |
| `409 ALREADY_DECIDED` | A alteração já tinha sido decidida. Duas aprovações ao mesmo tempo a aplicam uma única vez |
| `403 HUMAN_REVIEW_REQUIRED` | Uma chave de API tentou decidir. Permita com `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | O chamador propôs a alteração. Permita com `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | A alteração define uma coluna que o revisor não pode ler, ou substitui vínculos com linhas que ele não pode ler |
| `429 TOO_MANY_PENDING` | Quem propõe já tem 200 alterações esperando. Defina outro limite com `maxPendingPerProposer` |
| `404` | O revisor não pode ler a linha de que a alteração trata |

Os revisores veem o que a própria segurança em nível de linha os deixa ler. Em uma tabela com um [tenant](/docs/collections/tenancy), uma proposta pertence ao tenant de quem a fez, e só os revisores desse tenant e os administradores a veem. Uma alteração cuja linha foi excluída depois é mostrada aos administradores.

Uma inserção proposta ainda não tem linha para ler, então o `rls` da tabela é julgado pelos valores que ela propõe. Uma inserção é mostrada só aos administradores quando isso não pode ser decidido: uma regra em SQL puro, uma regra que consulta outra tabela, uma regra sobre uma coluna que a proposta deixa de fora, ou políticas mantidas fora do Corabase.

Um revisor pode rejeitar a própria proposta. Quem apenas propõe não pode retirar uma.

Uma coluna que um hook ou um valor padrão preenche, como "criado por", contém o revisor, porque foi ele quem fez a escrita. Quem propôs fica guardado na alteração, em `cora.staged_changes`.

Duas falhas deixam a fila e a linha em desacordo:

- Se o servidor para entre marcar uma alteração como aprovada e escrever a linha, a alteração continua aprovada e a linha não muda.
- Se a conexão com o banco de dados cai durante o commit da escrita, a alteração volta para a fila embora a linha tenha sido escrita. Uma atualização ou uma exclusão é então sinalizada como desatualizada. Uma inserção que não nomeia um `recordId` não é, então procure a linha antes de aprová-la de novo.

## Campo de estado: adicione a política

`reviewRls()` constrói a política restritiva. Espalhe-a no `rls` da tabela, depois das regras que permitem ao agente escrever:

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

Uma role de agente pode então inserir uma linha só como `draft`, e atualizar uma linha só enquanto ela é `draft` e continua `draft`. O Postgres recusa qualquer outra coisa, pela API ou por qualquer outra entrada com a role de usuário. O contexto confiável do servidor, a role `admin` e as roles de revisor passam sem restrição.

## Adicione a fila ao painel administrativo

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

Cada tabela revisada ganha um botão **Review queue (N)** ao lado do seletor de visualizações. Ele abre a fila:

- uma alteração em espera mostra se insere, atualiza ou exclui, quem a propôs, o motivo dado e uma comparação campo a campo, com o valor antigo riscado e o novo ao lado;
- uma linha com campo de estado mostra os seus campos, e Approve e Reject definem o estado dela.

| Tecla | O que faz |
|---|---|
| `j` / `k` | Próxima, anterior |
| `a` | Aprovar |
| `r` | Rejeitar |
| Espaço | Adiciona a entrada a uma seleção, que os botões na parte de baixo decidem em um único batch |

Uma nota digitada na parte de baixo é salva com a decisão.

A fila mostra 100 entradas por vez, o máximo que um batch pode decidir, com setas para o restante. Um valor com mais de 240 caracteres aparece cortado, com um botão que o mostra inteiro.

A função verifica a configuração em relação às tabelas do backend na primeira requisição, e responde `500 REVIEW_CONFIG_INVALID` citando cada problema: uma coluna que não existe ou que não contém texto, ou um valor fora do enum dela.
