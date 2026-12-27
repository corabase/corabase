---
sourceHash: b6dfd5e0fc390139
title: Tenancy
sidebar_label: Tenancy
description: Defina o escopo de cada linha de uma tabela para um site, organização ou workspace com uma única declaração de tenant, aplicada pelo row-level security do Postgres.
---

## O que ele faz

`tenant` em uma tabela define a coluna que armazena o tenant ao qual uma linha
pertence (um site, uma organização, um workspace) e especifica de onde o tenant do
chamador é originado. A partir dessa única declaração, o Corabase gera:

- **Uma política RLS restritiva**, `<table>_tenant_scope`. Políticas restritivas
  são combinadas com `AND` a qualquer outra política na tabela, portanto a tenancy restringe o que o
  `rls` da tabela permite e nunca o amplia. Uma regra
  `access: "public"` em outro lugar do arquivo não consegue remover esse limite.
- **Uma coluna `NOT NULL` e indexada.** Uma linha sem tenant não pertenceria a ninguém,
  e uma coluna de tenant não indexada transformaria qualquer leitura em uma busca sequencial (sequential scan).
- **O tenant nas operações de escrita.** Uma criação que deixa o campo vazio recebe o
  tenant do chamador quando este possui exatamente um. Qualquer valor ambíguo ou desconhecido é
  recusado (veja [Escritas](#escritas)).
- **Um trigger que mantém as linhas no seu tenant.** Uma atualização que move uma linha para
  outro tenant é recusada, tanto na API quanto no SQL executado como o chamador.

Como o Postgres aplica essas restrições, o painel de administração, a API REST, o SDK e o SQL
executado como o chamador veem todos as mesmas linhas.

**Em um projeto do `cora init`, use a [tabela de membros](#vários-tenants-por-usuário-uma-tabela-de-membros)**, mesmo com um tenant por usuário: no runtime gerenciado, nada pode colocar uma claim no token.

## Um tenant por usuário: uma claim

Quando cada usuário pertence a exatamente um tenant, inclua-o em seu token de sessão
e especifique o nome da claim:

```ts
import { defineTable, col } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id:     col.uuid().primaryKey().defaultRandom(),
        siteId: col.uuid().notNull(),
        title:  col.text().notNull(),
    },
    tenant: { field: "siteId", from: { claim: "site_id" } },
    rls: [{ operation: "all", access: "authenticated" }],
});
```

A política compara o `site_id` da linha com a claim `site_id`, convertida para o
tipo da coluna. A
claim vem do seu provedor de identidade ou do hook de autenticação
`customizeAccessToken` (`auth.hooks`, veja [Autenticação](/docs/backend/authentication/);
o runtime gerenciado não possui rotas para hooks, portanto isso requer um backend ejetado).
Claims reservadas como `uid`, `roles` e `aal` não podem nomear um tenant: elas
são gravadas após as claims customizadas, logo um hook não pode sobrescrevê-las, e uma configuração
que utiliza uma delas será recusada.

## Vários tenants por usuário: uma tabela de membros

Quando as pessoas trabalham em vários tenants (um editor em dois sites, um consultor em três
organizações), mantenha as associações em uma tabela própria:

```ts
// backend/schema/site-members.ts
import { defineTable, col } from "@corabase/server/schema";

// One row per person per site they work on.
export const siteMembers = defineTable("site_members", {
    columns: {
        id:     col.uuid().primaryKey().defaultRandom(),
        userId: col.uuid().notNull(),
        siteId: col.uuid().notNull(),
    },
    // Members read their own rows. Required: the tenancy policy reads this
    // table as the caller, so without it nobody but an admin sees a post.
    rls: [{ operation: "select", ownerField: "userId" }],
});
```

```ts
// backend/schema/posts.ts
import { defineTable, col } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id:     col.uuid().primaryKey().defaultRandom(),
        siteId: col.uuid().notNull(),
        title:  col.text().notNull(),
    },
    tenant: {
        field: "siteId",
        from: { membership: { table: "site_members", userField: "userId", tenantField: "siteId" } },
    },
    rls: [{ operation: "all", access: "authenticated" }],
});
```

`membership.table` é o identificador (slug) da tabela de associação; `userField` e
`tenantField` são chaves de coluna nela.

A política é um `EXISTS` correlacionado sobre `site_members`: "o chamador é um
membro do site desta linha?", respondido na mesma consulta. Nada é inserido no
token, portanto adicionar ou remover uma associação passa a ter efeito na instrução seguinte,
sem a necessidade de fazer login novamente.

A tabela de associação deve permitir que os chamadores leiam suas próprias linhas, porque uma
política é avaliada como o usuário que faz a consulta e o próprio RLS da tabela de associação
é aplicado dentro dela. A inicialização (boot) recusa configurações onde isso não acontece, e o erro indica
a regra a ser adicionada. A inicialização também recusa uma tabela de membros que não existe, não possui qualquer uma
das colunas especificadas ou não está armazenada no mesmo banco de dados Postgres.

## Cadastrando um novo tenant

Um usuário que cria um site ainda não é membro dele, e uma criação precisa passar por
duas regras: a regra `insert` e uma regra `select` que admita a nova linha, porque o
servidor lê a linha de volta ao inseri-la. Uma regra `select` que exige uma associação a
recusa com `403 WRITE_DENIED`. Crie o site e sua primeira associação em um único
[lote](/docs/sdk/writing/#writing-across-tables), que grava ambos ou nenhum, a partir de uma
[função personalizada](/docs/backend/custom-functions/) executada como o servidor em nome do
usuário que a chamou:

```ts
// backend/functions/sites.ts
import { defineFunction, getUser, requireAuth } from "@corabase/server/functions";

export default defineFunction((app, { corabase }) => {
    // POST /api/functions/sites { "name": "…" }
    app.post("/", requireAuth, async (c) => {
        const user = getUser(c);
        const { name } = await c.req.json();
        if (!user || typeof name !== "string" || !name.trim()) return c.json({ error: "A name is required" }, 400);

        const { data: [site] } = await corabase.dataAsAdmin.batch([
            { op: "create", table: "sites", values: { name }, ref: "site" },
            { op: "create", table: "siteMembers", values: { userId: user.uid, siteId: { $ref: "site.id" } } },
        ]);
        return c.json(site, 201);
    });
});
```

Assim, a tabela `sites` não precisa de nenhuma regra `insert` para usuários.

## A quem ele não se aplica

`bypassRoles` lista as roles que leem e escrevem em todos os tenants. O
padrão é `["admin"]`, para que o painel de administração não exiba uma tabela vazia
para um admin. Um array vazio significa que nenhuma role faz o bypass; o contexto
confiável do próprio servidor (migrações, fluxos de autenticação) continua fazendo.

```typescript
tenant: { field: "siteId", from: { claim: "site_id" }, bypassRoles: ["admin", "support"] }
```

## Escritas

Toda recusa é um erro `400` que indica o campo, antes que o banco de dados seja consultado:

| Código | Quando |
|---|---|
| `TENANT_REQUIRED` | Uma criação omitiu o campo e o chamador não possui nenhum tenant, pertence a vários ou possui uma role de bypass. Envie o tenant na escrita |
| `TENANT_MISMATCH` | A escrita especifica um tenant ao qual o chamador não pertence |
| `TENANT_IMMUTABLE` | Uma atualização moveria a linha para outro tenant. Crie-a no outro tenant e delete esta, ou faça isso usando uma role listada em `bypassRoles` |

O SQL executado como o chamador recebe as mesmas respostas do Postgres: o `WITH CHECK`
da política recusa um tenant externo, e um trigger `BEFORE UPDATE` recusa uma
transferência (`42501`). Um chamador em uma role de bypass fica isento de todos os três casos.

## O campo

- Uma coluna de texto, `uuid`, enum ou inteiro (`numeric` também), ou uma relação
  `belongsTo` para a tabela de tenants. No caso de uma relação, sua coluna de chave estrangeira é
  o campo; nenhuma segunda coluna é criada.
- Deve ser declarado na tabela e ser legível: o esquema é recusado quando o
  campo está ausente, é de outro tipo ou está restrito por `.private()` ou
  `.access({ read })`. Os tipos verificam se o campo faz referência a uma coluna válida.
- A coluna torna-se `NOT NULL` independentemente de como foi declarada, e é indexada.
- Não pode ser em uma view: o row-level security é o que garante a imposição da regra.

## O que ele não cobre

- **Referências entre tenants.** O Postgres verifica uma chave estrangeira sem considerar o
  row-level security, portanto um post do site A pode ser salvo com o `categoryId` de uma
  categoria do site B. A linha da categoria continua ilegível, mas o vínculo é armazenado,
  e a recusa de um id que não existe revela ao chamador quais ids existem.
  Exija o mesmo tenant com uma regra restritiva para cada chave desse tipo:

  ```ts
  import { defineTable, col } from "@corabase/server/schema";
  import { policy } from "@corabase/types";

  export const posts = defineTable("posts", {
      columns: {
          id:         col.uuid().primaryKey().defaultRandom(),
          siteId:     col.uuid().notNull(),
          categoryId: col.uuid().notNull(),
      },
      tenant: { field: "siteId", from: { claim: "site_id" } },
      rls: [
          { operation: "all", access: "authenticated" },
          {
              operations: ["insert", "update"],
              mode: "restrictive",
              condition: policy.true(),
              check: policy.existsIn({
                  table: "categories",
                  where: policy.and(
                      policy.compare(policy.field("id"), "eq", policy.outerField("categoryId")),
                      policy.compare(policy.field("siteId"), "eq", policy.outerField("siteId"))
                  ),
              }),
          },
      ],
  });
  ```

  Para uma chave que pode ficar vazia, envolva a verificação em `policy.or(…)` com
  `policy.compare(policy.field("categoryId"), "eq", policy.literal(null))`. Um vínculo
  muitos-para-muitos é coberto declarando sua tabela de junção como uma tabela com as
  mesmas regras.
- **Arquivos.** Uploads não são linhas. Defina o escopo deles por caminho usando a
  [autorização de armazenamento](/docs/backend/storage-authorization/), por exemplo, uma
  pasta por site.
- **Navegação.** As tabelas são exibidas ou ocultadas no CMS por role, não por
  tenant. Um membro de um site vê as mesmas tabelas que todos os outros, contendo
  apenas as linhas do seu site.
- **Infraestrutura separada.** Todos os tenants compartilham o mesmo banco de dados e o mesmo servidor.
  Quando os tenants não puderem compartilhar infraestrutura de forma alguma, forneça a cada um seu próprio
  deployment.

## Relacionados

- [Row-level security](/docs/collections/security-rules/): as regras com as quais a tenancy é combinada via AND
- [Acesso a campos](/docs/collections/field-access/): permissões de leitura e escrita por campo
- [Autorização de armazenamento](/docs/backend/storage-authorization/): quem lê e grava quais arquivos
