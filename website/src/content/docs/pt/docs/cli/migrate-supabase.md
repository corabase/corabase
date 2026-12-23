---
sourceHash: 38bd0b725e2a9dc9
title: "CLI: Migrar do Supabase"
sidebar_label: Migrar do Supabase
description: "cora migrate supabase transforma um banco de dados do Supabase ou uma pasta supabase/migrations em um projeto Corabase: tabelas, políticas, contas, buckets, funções e gatilhos, com um relatório do que precisa de uma pessoa."
---

## Visão Geral

`cora migrate supabase` lê o schema de um projeto Supabase e escreve um projeto Corabase a
partir dele, com um relatório do que foi convertido, do que precisa de uma pessoa e do que
não pôde ser transferido.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

Ele converte o schema. As contas, as linhas e os arquivos não são copiados; a
[receita de migração](/docs/recipes/migrate-from-supabase/) trata disso, das edge
functions e do deploy.

## A origem

O primeiro argumento é um destes:

- **Uma pasta `supabase` ou `supabase/migrations`.** As migrações rodam em um
  Postgres dentro do próprio processo do comando, e o `config.toml` diz quais
  schemas a API servia e quais buckets existem. `seed.sql` não é lido. Uma
  migração que não roda interrompe o comando com o arquivo e a linha dela, e
  nada é escrito.
- **Uma string de conexão**, com a role `postgres`. Use-a quando o banco de dados
  tem mudanças que nenhuma migração contém. A conexão é criptografada, a menos que a URL
  diga `sslmode=disable` ou aponte para esta máquina. O Supabase assina os próprios
  certificados, então um deles só é verificado com `sslmode=verify-full&sslrootcert=<file>`.

A origem é apenas lida. Um banco de dados recebe uma única transação somente leitura, que
sofre rollback.

O segundo argumento é o diretório do projeto (`./corabase-app` por padrão). Se ele for
novo, a estrutura do projeto é gerada antes. Em um projeto Corabase que já existe, os arquivos
novos são adicionados. Os arquivos de contas, armazenamento e recursos que o `cora init` escreveu
são substituídos se ninguém os editou. Se qualquer outro arquivo já estiver lá com outro
conteúdo, o comando o nomeia e não escreve nada, a menos que você passe `--force`,
que guarda a sua versão como `<file>.before-migration`. Um `.env` existente nunca
é alterado.

## Opções

| Opção | O que faz |
|---|---|
| `--dry-run` | Imprime o relatório e não escreve nada |
| `--json` | Imprime o relatório como um único documento JSON |
| `--force` | Substitui arquivos que o projeto já tem, guardando uma cópia de cada um. `backend/schema/index.ts` é mesclado, não substituído |
| `--expose-schema <name>` | Deixa as requisições chegarem também às tabelas deste schema, sob as políticas delas. Repita para vários |

O comando termina com 0 quando escreveu o projeto (ou, com `--dry-run`, o planejou),
mesmo que restem coisas para uma pessoa. Um script lê `items` em `--json` e
procura um `outcome` igual a `needs-a-person` ou `not-carried`. Ele termina com 1 quando
nada foi escrito.

## O que ele escreve

| No Supabase | No projeto |
|---|---|
| Tabelas, relações, checks, índices simples | `backend/schema/<table>.ts` |
| Políticas | o `rls` da tabela |
| `auth.users` | uma tabela de contas: `cora.users`, ou `cora.auth_users` quando a origem tem uma tabela chamada `users` |
| Funções e gatilhos | `backend/sql/10-functions.sql` e `20-triggers.sql` |
| Outros índices, restrições `EXCLUDE`, chaves estrangeiras de várias colunas, valores padrão que chamam uma função | `backend/sql/30-constraints.sql` |
| Desligar e religar os gatilhos transferidos durante a carga das linhas | `scripts/before-rows.sql` e `after-rows.sql` |
| Buckets, e as políticas em `storage.objects` | `backend/resources.ts` e `backend/storage.ts` |
| O que precisa ser portado à mão | `backend/sql/_drafts.sql`, comentado |
| O relatório | `SUPABASE-MIGRATION.md` |

Os ids continuam sendo `uuid`, e as contas mantêm os ids que tinham. Onde uma política ou uma
função chama `auth.uid()`, ela passa a chamar `supabase.uid()`: uma função que pertence ao
projeto, em `backend/sql/00-supabase.sql`, e que retorna `NULL` para um chamador
desconectado, como a do Supabase. O schema `supabase` e as funções dele são
seus: mantenha-os, renomeie-os ou remova-os quando nenhuma política os usar.

## Regras de acesso

Nenhuma tabela fica mais aberta aos usuários do que era. Quando o comando não consegue
traduzir uma política com exatidão, ele lista a política com o SQL dela e fecha a
tabela (`rls: "admin-only"`): os administradores e o código do próprio servidor chegam a ela,
e mais ninguém até você escrever as regras.

Uma tabela é fechada quando:

- uma política lê uma claim do token que o Corabase não traz, como `app_metadata`;
- uma política chama uma função que foi retida, ou lê uma tabela cujas linhas os
  chamadores não podem mais ver;
- os privilégios dela são concedidos coluna por coluna;
- a segurança em nível de linha estava desligada, ou ligada sem nenhuma política;
- o schema dela não era servido pela API, e `--expose-schema` não o nomeia.

Quando um gatilho que protege uma tabela não é transferido, as operações que ele protegia
ficam fora das regras da tabela.

Os administradores são novos: a role `admin` do Corabase lê e escreve em todas as tabelas,
inclusive nas fechadas. Nenhuma conta importada recebe essa role.

Uma política que usa `auth.email()` só admite um chamador depois que o endereço dele é
verificado, e nunca um convidado: qualquer pessoa pode se cadastrar com um endereço que não é
dela. Uma conta importada mantém o estado que tinha.

Quando a origem não diz quais schemas a API dela servia, o comando presume
`public`, e o relatório informa isso.

## O que precisa de uma pessoa

- **Funções** que usam os schemas do próprio Supabase (`auth.users`, `net`, `vault`),
  testam a role do banco de dados com `current_user` ou leem outras claims do token.
- **Gatilhos em `auth.users`**, como o que cria um perfil. Ligue-o
  depois que as contas forem importadas, ou escreva-o como um
  [hook de autenticação](/docs/backend/hooks/).
- **Funções que o aplicativo chamava com `supabase.rpc()`**. Declare cada uma com
  [`defineRpc`](/docs/backend/rpc/).
- **Views, jobs agendados e edge functions.** Eles são listados, não convertidos.
- **Políticas de armazenamento** que testam mais do que o bucket e uma pasta com o nome
  do chamador. O que elas permitiam fica só para administradores.
- **Buckets privados com arquivos em `public/`.** O Corabase serve a qualquer pessoa uma chave
  que começa com `public/`, em todos os buckets. Mova esses arquivos antes de
  copiá-los. O relatório os conta quando lê um banco de dados em uso.
- **Contas banidas, excluídas, de convidados ou sem e-mail.** Os passos do relatório
  as trazem desativadas, para que as linhas que apontam para elas sejam carregadas. Uma
  sem e-mail recebe um endereço provisório. `cora users update <id> --enable`
  ativa uma.
- **Segundos fatores**, que não são importados: uma conta assim faz login sem
  ele até que o dono o configure de novo.
- **Tabelas em que as pessoas podem adicionar, mas não ler**, como um formulário de contato,
  precisam de uma opção no seu aplicativo. Adicione a linha com `returning: false`
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read)
  via REST). Se a linha nova for pedida de volta, a API recusa a inserção, porque o
  chamador não pode lê-la. No Supabase, isso é `.insert()` sem `.select()`.
- **Limites de tamanho e de tipo de arquivo de um bucket**, e chaves estrangeiras adiáveis
  (deferrable).

Valores que parecem credenciais são removidos de todos os arquivos e do
relatório: formatos de chave conhecidos, e o que vem depois de um cabeçalho, uma variável ou um
parâmetro de URL com nome de credencial (`Authorization`, `apikey`, `…_token`, `…_secret`). Uma
credencial que parece uma palavra comum pode escapar disso, então leia o relatório antes de
compartilhá-lo.

Isto é listado como não transferido: tabelas sem chave primária, partições, uma tabela
chamada `index`, a segunda de duas tabelas cujos nomes só diferem pelo schema ou por
maiúsculas e minúsculas, e políticas em `realtime.messages`.

## Depois dela

Leia "Needs a person" no relatório, instale as dependências e faça push para um
banco de dados novo:

```bash
cora db push
```

Na primeira vez, use `cora db push`, e não `cora db generate` e `cora db migrate`.
Uma migração não executa `backend/sql`, e as políticas podem chamar funções de lá.

Depois siga "Next steps" no relatório. Ele tem os comandos para as contas e
as linhas, com todos os schemas que têm tabelas. As linhas são carregadas em uma única transação,
com os gatilhos transferidos desligados. Os comandos também funcionam no banco de dados de
desenvolvimento gerenciado, e `cora db url` imprime o endereço de que eles precisam.

Nunca aponte `DATABASE_URL` para o banco de dados do Supabase: um push altera o banco de dados
que recebe.

## Próximos Passos

- **[Migrando do Supabase](/docs/recipes/migrate-from-supabase/)**: copiar as contas, as linhas e os arquivos (do passo 4 em diante), portar as edge functions, fazer o deploy
- **[Segurança em nível de linha](/docs/collections/security-rules/)**: escrever as regras de uma tabela que a migração fechou
- **[Procedimentos remotos](/docs/backend/rpc/)**: chamar do aplicativo uma função SQL transferida
