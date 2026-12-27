---
sourceHash: 94fb8f0ba2c83e14
title: "Receita: Migrando do Supabase"
sidebar_label: Migrando do Supabase
description: "Mova um projeto Supabase para o Corabase: converta o esquema com um comando, copie as contas, as linhas e os arquivos mantendo os IDs de usuário, porte as edge functions e faça o deploy, tudo a partir da CLI."
---

## Visão Geral

Isto move um projeto Supabase (tabelas, segurança em nível de linha [row-level security], funções e
gatilhos SQL, usuários, buckets de armazenamento, edge functions) para um projeto Corabase,
localmente primeiro e depois no [Corabase Cloud](/docs/deployment/cloud/). Para continuar
executando no banco de dados do Supabase em vez de abandoná-lo, consulte
[Supabase](/docs/deployment/existing-database/#supabase) na página de banco de dados existente.

## 1. Converter o esquema

O `cora migrate supabase` lê a sua pasta `supabase` e escreve um novo projeto Corabase em `my-app`:

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

Se o banco de dados tem mudanças que não estão em nenhuma migração, informe a string de
conexão dele em vez da pasta (dashboard do Supabase: Connect → Direct connection, com a role
`postgres`). Nos dois casos a origem é apenas lida. A
[página do comando](/docs/cli/migrate-supabase/) lista o que ele converte e como.

Os IDs continuam `uuid`, e as contas mantêm os seus. Nenhuma tabela fica mais aberta do que
era: se uma política não pôde ser traduzida com exatidão, a tabela dela fica fechada para
todos, exceto administradores.

## 2. Ler o relatório

O `my-app/SUPABASE-MIGRATION.md` lista em "Needs a person" o que fica fechado ou desligado até
você decidir: escreva as regras que essas tabelas devem ter e porte as funções que usavam os esquemas próprios do Supabase
ou o `pg_net` (para essas, uma [função customizada](/docs/backend/custom-functions/) é melhor).

A seção "Next steps" tem os comandos das etapas 3 e 4 com os seus próprios esquemas e gatilhos.
Onde forem diferentes desta página, execute os do relatório.

## 3. Criar o novo banco de dados

```bash
cd my-app
pnpm install
cora db push
```

Sem `DATABASE_URL`, isto usa o banco de desenvolvimento do próprio projeto. Aponte-a para um
banco novo e vazio quando se mudar para ele, e nunca para o do Supabase: um push altera o banco
de dados que recebe.

O push cria as tabelas, executa os arquivos SQL de `backend/sql` e depois cria as políticas.
Use-o na primeira vez, e não `cora db generate` e `cora db migrate`: uma migração não executa
o `backend/sql`.

Uma função que o navegador chamava com `supabase.rpc('fn')` é declarada com
[`defineRpc`](/docs/backend/rpc/), ao lado das tabelas. Ela é então servida em
`POST /api/rpc/<name>` e roda como o chamador sob row-level security, de modo que uma
função `SECURITY DEFINER` se comporte como fazia no Supabase:

```ts
// backend/schema/rpc.ts, exported from backend/schema/index.ts
import { defineRpc, json } from "@corabase/server/schema";

export const getPublicProposal = defineRpc("get_public_proposal", {
    access: "public",                         // supabase's anon key; "authenticated" for signed-in only
    args: { token: json.string().required() } // validated before the function runs
});
```

```ts
// in the browser: supabase.rpc("get_public_proposal", { token })
const proposal = await corabase.rpc("get_public_proposal", { token });
```

Apenas funções declaradas podem ser chamadas, e cada uma do tipo `public` possui rate limit.
Uma função que realiza escritas precisa de `write: true`.

## 4. Copiar os dados, mantendo os IDs de usuário

Mantenha os IDs de usuário do Supabase para que cada `owner_id` continue apontando para o seu usuário:
importe os usuários primeiro, com seus IDs, e depois as tabelas da aplicação.
O comando `cora users import` cria as contas com os IDs que elas tinham, com seus
hashes de senha do Supabase quando você passa `--password-hashes bcrypt`, não envia
e-mails e ignora contas cujo ID ou e-mail já existam, permitindo que seja executado
novamente. Ele alcança o Corabase Cloud como qualquer outro comando `cora users`
(`--project <slug>`, ou `--cloud` em um diretório vinculado).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

Ele reporta cada conta como criada, ignorada ou falha com o motivo, e
retorna código 1 quando houver falhas. Consulte [Importando contas](/docs/cli/project/#importing-accounts)
para conhecer as colunas que ele lê (`display_name` e `roles` também).

Em seguida, as tabelas da aplicação, com o `pg_dump` apontando para a origem e o
destino. `TARGET_URL` é a string de conexão do novo banco de dados: sua
`DATABASE_URL`, ou no Corabase Cloud a `connectionString` que
`cora cloud db connect --reveal` exibe enquanto estiver em execução.

A exportação deixa de fora as contas banidas, excluídas, de convidados ou sem e-mail:
se importada, uma conta banida poderia fazer login novamente. Os dois primeiros comandos
abaixo as adicionam desativadas, para que as linhas que apontam para elas sejam carregadas.
Uma conta sem e-mail recebe um endereço provisório. `cora users update <id> --enable` ativa uma conta.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

As senhas são transferidas como hashes. O Supabase armazena bcrypt em
`auth.users.encrypted_password`, então cada usuário faz login com a senha que
já possui, com o mesmo ID de antes, e seu primeiro login substitui o
hash pelo padrão do próprio Corabase. Uma conta que não possuía senha (magic link, um
provedor OAuth) tem um `encrypted_password` vazio e faz login da mesma forma que antes. Omita
a coluna e a flag para importar sem senhas: esses usuários farão login
com um magic link, um código por e-mail ou redefinição de senha.

## 5. Storage

Um bucket público do Supabase mapeia para uma fonte de [storage](/docs/backend/storage/)
com caminhos sob `public/`, que são servidos sem token. Copie os objetos
usando qualquer cliente S3, mantendo suas chaves.

## 6. Edge functions

Uma edge function em Deno torna-se uma [função customizada](/docs/backend/custom-functions/)
em `backend/functions/`. As substituições habituais:

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` dentro do handler |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` ou `corabase.sql` no servidor |
| um cliente com o JWT do usuário | `getSql(c)`: SQL como o chamador, sob row-level security |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([tarefas em segundo plano](/docs/backend/background-work/)) |

O Supabase permite que uma edge function execute por até 150 s; o padrão do Corabase é de 30 s. Uma
função que faz chamadas a um LLM declara seu próprio timeout, o qual o servidor limita a
`CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (300 s por padrão):

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Passe `getSignal(c)` para o `fetch` que chama o modelo, para que a chamada seja interrompida
quando a requisição for cancelada. Consulte [o timeout próprio de uma função](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. E-mail de login

O login por magic link e por código de e-mail requer um serviço de e-mail. Defina `SMTP_HOST`,
`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` e `SMTP_FROM` (`cora cloud env set`
no Cloud). Sem eles, a rota responde com 503, e `cora cloud status`
reporta `blockedOn: email_not_configured`.

## 8. Deploy

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

O deploy aplica `backend/sql` da mesma forma que o `cora db push`: o bundle transporta
os arquivos, e a inicialização da nova revisão executa cada arquivo novo ou modificado uma única vez, após
as tabelas e antes das políticas. Um arquivo que falhar interrompe a inicialização e exibe
o nome do arquivo, de forma que um erro em um deles apareça no deploy, e não em uma aplicação em execução.
