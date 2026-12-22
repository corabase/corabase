---
sourceHash: 67fea7de3bf572c0
slug: pt/docs/compatibility
title: Compatibilidade
description: O que o Corabase promete entre versões e o que não promete — os seis contratos versionados, como cada um falha e o que ainda pode mudar em uma versão minor.
---

O que o Corabase promete entre versões e o que não promete.

Este é o documento para ler antes de alterar qualquer coisa da qual um projeto
implantado ou um tenant em execução no Corabase Cloud já dependa. É também a
resposta honesta para "se eu desenvolver no Corabase hoje, o que vai quebrar para
mim mais tarde?"

## O que "beta" significa aqui

O Corabase está em beta público. A maioria dos projetos usa essa palavra para
significar "qualquer coisa pode quebrar", o que não diz ao leitor nada sobre o
que ele possa planejar, então aqui está o limite que este projeto realmente
estabelece:

> **A API com a qual você programa pode mudar em uma versão minor, com uma entrada no changelog.
> Seus dados não podem quebrar silenciosamente.**

A primeira metade é o comportamento comum da `0.x` e é descrita abaixo. A
segunda metade é a parte que vale a pena verificar, pois é uma afirmação sobre
mecanismos e não sobre intenções: os contratos versionados na próxima seção são
carimbados em um artefato ou banco de dados, cada um é verificado na inicialização
(boot) ou na entrada (intake), e cada um **falha de forma ruidosa e específica**
em vez de se degradar. Um envio de schema (schema push) que removeria uma coluna
é recusado por uma barreira destrutiva
(`packages/server-postgres/test/e2e/db-push-safety.test.ts`), e o próprio caminho
de atualização é um teste: o `upgrade-e2e.test.ts` restaura bancos de dados como
versões anteriores os deixaram, executa o caminho de migração atual sobre cada um
e assegura que as linhas sobrevivam — não apenas que a inicialização tenha
ocorrido.

O que beta realmente significa: recursos ainda estão faltando, alguns subsistemas
são mais novos que outros, e o formato de uma aresta imperfeita é que algo está
ausente ou é desajeitado, não que algo corrompa dados silenciosamente. O estado de
cada subsistema é publicado e datado em vez de ser deixado para você descobrir — a
tabela abaixo é essa publicação.

## Prontidão por subsistema

**Última revisão em 15 de dezembro de 2026, em relação à 0.42.0.** Releia a cada
minor; uma classificação que não mudou em três lançamentos está consolidada ou foi
esquecida, e esta nota está aqui para que a diferença seja verificada.

As três classificações significam:

- **Estável** — o formato está consolidado e coberto por um gate no CI. Ainda pode
  receber novos recursos; não será redesenhado de surpresa dentro da 0.x, e qualquer
  alteração que possa quebrar algo será anunciada no changelog.
- **Beta** — funciona e é usado em produção, e algo nele é sabidamente imperfeito:
  um limite que você pode atingir, um caso de borda desconfortável, uma decisão de
  design ainda não tomada. A parte imperfeita é nomeada nas notas, porque "beta" por
  si só não informa nada com o que você possa se planejar.
- **Experimental** — lançado para que possa ser usado e reportado. Espere encontrar
  as partes que ninguém usou ainda.

| Subsistema | Classificação | No que a classificação se baseia |
|---|---|---|
| REST API + SDK gerado | Estável | Rotas, nomes de consulta, cabeçalhos e cookies têm uma linha de base (`contracts/surfaces/http.txt` e `wire.txt`; uma remoção faz a CI falhar; consulte [Os gates que garantem isso](#os-gates-que-garantem-isso)); o `client-sdk-e2e` conduz o fluxo cadastro → login → leituras no escopo de RLS → atualização de token (refresh) → armazenamento → tempo real (realtime) de ponta a ponta |
| Autenticação — e-mail/senha, OAuth, OIDC, magic link, código de uso único | Estável | Doze provedores OAuth inclusos. O schema de autenticação é um contrato versionado, carimbado e verificado no boot |
| Autenticação — MFA (TOTP) | Beta | Registro, verificação e recuperação funcionam e são testados. A rotação de chaves está implementada para a chave de criptografia, e um administrador redefine o fator de um usuário bloqueado nas ações de usuário do Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Estável | A peça fundamental do produto. O comando `pnpm rls:check` audita um banco de dados ativo em relação a quinze verificações, e a suíte de e2e de RLS é executada a cada push |
| Armazenamento (Storage) | Estável | Local, S3 e GCS. Negação por padrão (default-deny) em produção desde a 0.17.0, e o scaffolding inclui um hook de autorização |
| Tempo real (Realtime) | **Beta** | Cada frame é uma leitura sob o próprio escopo RLS de seu assinante. Os sockets de um usuário em uma lista compartilham essa leitura, e uma lista filtrada por uma coluna da linha (`where owner == me`) só é consultada quando uma escrita puder atingi-la: 5.000 usuários, cada um observando suas próprias linhas, custam **uma** leitura por escrita, ~305 ms para entrega (medido, `tooling/scripts/bench-realtime-fanout.mts`). O limite é uma lista que apenas o RLS restringe: uma leitura por usuário distinto por escrita; portanto, 5.000 usuários na mesma lista não filtrada geram 5.000 leituras e ~2,6 s para o fan-out terminar. Correto em qualquer escala; filtre pela coluna que a política lê para manter em uma leitura |
| Busca vetorial (pgvector) | Beta | Toda coluna vetorial recebe um índice HNSW para distância de cosseno por padrão, ajustável por coluna via `col.vector({ dimensions, index })` (método, distâncias, parâmetros de construção) ou desativado, o que mantém uma varredura exata. O pgvector não pode indexar uma coluna com mais de 2.000 dimensões, portanto, essas ficam sem índice e realizam varredura |
| Sincronização offline | Beta | As mutações carregam chaves de idempotência que o servidor respeita, e os defeitos de perda de dados encontrados na auditoria de julho foram corrigidos. O modelo de conflito é last-write-wins (última escrita vence) sem mesclagem por campo |
| Histórico de entidades | Estável | Baseado em snapshots, validado por sua própria suíte de testes |
| Functions e crons | Estável | O ponto de entrada portátil (`@corabase/server/functions`) é um contrato versionado com sua própria seção de superfície de API |
| Servidor MCP + agent skills | Beta | O `@corabase/mcp` executa via stdio: cinquenta e três ferramentas, autenticação bearer por projeto, ferramentas destrutivas recusam alvos não locais a menos que haja consentimento explícito. Desde a 0.21, o servidor também pode montar um endpoint remoto `/mcp` — OAuth 2.1, dezessete ferramentas de dados (as quatro para apps salvos são experimentais), cada chamada sob o próprio RLS da pessoa autenticada — desativado a menos que `CORABASE_MCP_ENABLED=true`, e apenas para Postgres |
| Studio (SQL, schema, RLS, API explorer) | Beta | Usado diariamente em projetos reais. O branching está presente no pacote OSS e foi deliberadamente não exposto no Corabase Cloud, pois mover uma implantação em execução para uma branch ainda não tem um fluxo definido |
| CMS + painel de administração | Beta | Completo para CRUD, relações, campos de armazenamento e funções (roles). **A tabela de dados não possui semântica de grade (grid)** — sem `role`, sem `aria-rowindex`, `tabIndex` removido — de modo que usuários de teclado e leitores de tela não conseguem operar a visualização principal. Sem rascunhos, sem conteúdo por localidade (per-locale), sem rich text em blocos |
| Banco de desenvolvimento gerenciado PGlite | Beta | `cora dev` com configuração zero, sem Docker. Uma sessão por vez, logo as requisições são serializadas e a concorrência não pode ser reproduzida contra ele; comandos baseados no Atlas (`db push`, `generate`, `migrate`) planejam contra um segundo PGlite descartável iniciado para o comando; o `db branch` não funciona nele e informa isso |
| Helm chart | Beta | Renderiza a topologia de processos divididos e é publicado no registro OCI a cada lançamento. O padrão continua sendo um único contêiner |
| `@corabase/firebase` | Experimental | Firestore como uma fonte que o painel de administração lê diretamente, ao lado das tabelas do backend: `defineFirestoreCollection` em `frontend/src/cms`, passado como `externalCollections`. Sem RLS, sem interface SQL; o conjunto de recursos do Postgres não é transferido. O driver do Firestore ignora grupos de filtros `or(...)`/`and(...)`, portanto, uma consulta que use um deles lê todas as linhas permitidas pelos seus filtros simples |
| Corabase Cloud | **Beta privado** | Ativo, executando tenants reais, liberado em lotes. Sem autoatendimento (self-serve) |

Duas entradas acima são o custo honesto de publicar esta tabela: o fan-out em
tempo real para listas restringidas apenas pelo RLS e a acessibilidade da tabela
de dados são limitações abertas, não itens de roadmap, e ambas estão listadas em
vez de serem deixadas para o leitor descobrir.

Esta tabela é o que existe. O que ainda não existe está no
[roadmap](https://corabase.dev/roadmap), uma entrada por issue do GitHub, com o
subconjunto necessário para a versão 1.0 destacado.

## A promessa da 0.x

O Corabase está na versão `0.x`. Esta seção foi escrita para valer para cada versão
0.x em vez de apenas uma delas, para que não fique desatualizada a cada lançamento.
**Breaking changes na API TypeScript criada ainda são permitidas em uma minor**, e
o changelog é onde elas são anunciadas. O que *não* tem permissão para quebrar
silenciosamente é o conjunto de contratos versionados abaixo: cada um é gravado em
um artefato ou banco de dados, cada um é verificado no boot ou na entrada, e cada
um falha **de forma ruidosa e específica** em vez de se degradar.

Essa distinção é toda a promessa. Uma exportação renomeada custa um erro de
compilação e cinco minutos. Um bundle que inicializa com o runtime errado e serve
dados sutilmente incorretos custa um incidente, e os contratos existem para que a
segunda categoria não possa acontecer silenciosamente.

O Corabase Cloud consome exatamente esses contratos e nada mais. Qualquer coisa não
listada aqui é um detalhe de implementação do qual a plataforma não depende.

### Badges de versão e canaries

A documentação é publicada a partir da branch `main`, portanto, uma página pode
descrever algo que nenhuma versão estável possui ainda. Um badge *Since* indica a
primeira versão estável que a inclui, e o texto ao lado informa o que a versão
anterior faz.

Uma versão canary é uma compilação da `main` numerada de acordo com a versão
para a qual ela está caminhando: `0.25.0-canary.g<commit>` é a `main` naquele
commit, após a 0.24.0 e antes da 0.25.0, e o comando `cora upgrade --to canary`
instala a mais recente. Ela traz tudo o que havia chegado à `main` quando foi
compilada, portanto, um badge indicando sua versão se aplica a você, e a
observação sobre a versão anterior descreve a versão estável da qual você veio.

## O que a 1.0 promete

A partir da 1.0, a API escrita pelo desenvolvedor para de mudar em minors. Esta seção
diz qual parte dela: algumas centenas de nomes e formatos de transmissão, próximos do
que nossos próprios apps, os exemplos, a documentação e as skills para agentes já
usam. Todo o resto é declarado experimental ou interno antes da 1.0, para que ninguém
construa sobre isso por acidente. Até a 1.0 ser lançada,
[a promessa da 0.x](#a-promessa-da-0x) acima continua valendo.

### Pacote por pacote

O script de lançamento versiona todos os pacotes juntos, então cada pacote passa a
ser 1.0.0. O número da versão é compartilhado; a promessa não.

| Pacote | Promessa da 1.0 |
|---|---|
| `@corabase/server` | **Congelado**: os nomes selecionados abaixo, na raiz, em `/functions` e em `/schema` |
| `@corabase/server-postgres` | **Congelado**: os nomes selecionados abaixo. `@corabase/server-postgres/supabase`, que a migração do Supabase na CLI executa, é **interno** |
| `@corabase/client` | **Congelado**, exceto o SDK do plano de administração (usuários, chaves, backups, schema, cron), que é **experimental** |
| `@corabase/app` (com `/vitePlugin`) | **Congelado**: os nomes selecionados abaixo |
| `@corabase/cms` | **Congelado**: os nomes selecionados abaixo |
| `@corabase/ui` | **Congelado**: cerca de 45 componentes por nome e props, `cls`, `ErrorBoundary`, `Icon` e os nomes de papel dos tokens em `theme.css` |
| `@corabase/studio` | **Congelado**: `CorabaseStudio` e sua configuração |
| `@corabase/rls-check` | **Congelado**: as flags do binário, os códigos de saída e um resultado JSON versionado |
| `@corabase/cli` | **Congelado**: os comandos e as flags documentadas listados abaixo. `cora cloud` é **experimental**. As exportações JavaScript do pacote são **internas** |
| `@corabase/firebase` | **Experimental** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Experimental** |
| `@corabase/mcp` | **Interno** como API JavaScript; suas ferramentas ficam fora da promessa |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Interno**: nenhuma promessa no nível de importação. Importe o que precisar dos pacotes congelados, que o reexportam |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` e `/mcp-view` | **Interno**: pontos de entrada usados pela nossa própria imagem de runtime, pelo Studio e pelos apps salvos |

Os três significados:

- **Congelado**: um nome ou formato listado aqui não é removido, renomeado nem tem seu
  significado alterado antes da 2.0. Novos nomes podem ser adicionados em qualquer
  minor.
- **Experimental**: lançado e utilizável, e pode mudar em uma minor com uma entrada no
  changelog.
- **Interno**: compartilhado entre nossos próprios pacotes. Qualquer lançamento pode
  alterá-lo. `@corabase/types`, `common` e `utils` são internos para você, mas a imagem
  de runtime os substitui por baixo de cada app implantado, então continuamos
  protegendo suas exportações com um gate (`check:api-surface`): uma remoção ali
  quebraria um bundle implantado no boot.

### Hono e zod fazem parte do contrato

`defineFunction` recebe e retorna um app `Hono<HonoEnv>`, e a raiz reexporta o `z` do
zod. O Corabase não encapsula nenhuma das duas bibliotecas: ambas são **contratos
fixados**. A major do Hono e do zod com que a 1.0 for lançada faz parte da promessa da
1.x, e mover qualquer uma delas para uma nova major é uma major do Corabase. As tabelas
de autenticação do drizzle são internas.

### Os nomes congelados

| Superfície | Congelado | Fora da promessa |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` e seus builders, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, os hooks de tabela, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | As constantes de marca, os reescritores `LEGACY_*` |
| Funções (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, os helpers de autenticação `get*`, `has*`, `is*` e `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Os detalhes internos de `HonoEnv` |
| Raiz do servidor (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, as factories de provedores OAuth, `createCustomAuthAdapter`, os controladores de armazenamento, `createEmailService`, a API de jobs, os tipos das ferramentas MCP | O contrato do driver (indo para `@corabase/server/driver`), os helpers de teste (indo para `@corabase/server/testing`), o código de bundle, boot, pod, métricas e probes |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Os helpers da CLI, as tabelas de autenticação do drizzle, os detalhes internos de CDC e branching |
| HTTP | Rotas de autenticação; rotas de dados (list, query, count, get com `ETag`, create, update com `If-Match`, delete, bulk, batch, nested); rotas de armazenamento; funções e RPC; frames de tempo real; `/health`, `/livez`, JWKS; o envelope de erro REST e `{data, meta}` | `/api/admin/*`, os frames de socket do Studio |
| SDK do cliente (`@corabase/client`) | `createCorabaseClient` e suas opções, o CRUD de tabelas e o query builder, `listen` e `observe`, o núcleo de autenticação (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, a sessão), o armazenamento, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, a configuração offline e o `database.types.ts` gerado | O plano de administração (usuários, chaves, backups, schema, cron), os helpers de Apple JS, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` e seus tipos de opções, os hooks de linhas (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, os componentes de formulário e de detalhe de registro, as ações integradas, um único mecanismo de slots, um único `FieldProps`, `CorabasePlugin`, as cinco funções do plugin do Vite | Os objetos de contexto (use os hooks `use*`), `cms-types` como pacote, `forms`, `app/debug`, os apps salvos |
| Kit de UI (`@corabase/ui`) | Cerca de 45 componentes (nomes e props), `cls`, `ErrorBoundary`, `Icon`, os nomes de papel dos tokens | As classes geradas, os mixins, os ícones por nome, os gráficos, os detalhes internos de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` e suas flags documentadas | `cora cloud`; os comandos de dados, usuários, logs e console; `eject`; `db branch` |
| Configuração e ambiente | As chaves de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), os caminhos fixos do projeto, as variáveis de ambiente públicas, todas as que a documentação descreve (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` com `S3_*` e `GCS_*`, `SMTP_*` e outras; a lista é `tooling/scripts/env-registry.mjs`), o schema `cora`, os papéis `cora_user`, `cora_admin` e `cora_admin_request`, os cabeçalhos `x-corabase-*` | As variáveis internas dessa lista: a infraestrutura `CORABASE_*` não documentada |

Antes da 1.0, cada barrel é reduzido a esses nomes, e cada superfície congelada recebe
uma linha de base aplicada, de modo que uma remoção faça a CI falhar (consulte
[Os gates que garantem isso](#os-gates-que-garantem-isso)).

### Depreciação: dois lançamentos para cada remoção

Um nome público renomeado ou movido mantém a grafia antiga por pelo menos uma minor,
como uma declaração marcada com `@deprecated` que indica o substituto, para que o seu
editor a risque. Uma função depreciada também registra um aviso uma vez por processo.
A remoção chega em um lançamento posterior, nunca no que faz a depreciação. Tudo o que
ainda estiver depreciado quando a 1.0 for lançada permanece até a 2.0.

### Nomes de antes da renomeação

O Corabase se chamava Rebase até a 0.39. O Corabase não grava mais os nomes antigos, e
lê cada um dos seguintes durante toda a 1.x, registrando um aviso uma vez por processo.
Eles são removidos na 2.0:

- as variáveis de ambiente `REBASE_*`, lidas como seus nomes `CORABASE_*`
- um arquivo de projeto `rebase.json`, lido como `corabase.json`
- o binário `rebase`, que executa `cora`
- a chave `"rebase"` em `corabase.json`, lida como `"corabase"`
- os nomes de ferramentas MCP `rebase_*`, atendidos como seus nomes `corabase_*`
- os cabeçalhos de requisição `x-rebase-*`, lidos ao lado de `x-corabase-*`
- as referências de arquivo `rebase-storage:`, que permanecem nas linhas que as contêm
  e sempre são resolvidas

Os aliases de código `Rebase*` (`RebaseClient`, o singleton `rebase` e os demais) foram
removidos: importe os nomes `Corabase*`. O CHANGELOG lista cada um com seu substituto.
Nomes que um banco de dados já contém (o schema de compatibilidade `rebase`, carimbos
em linhas existentes, nomes derivados) nunca são renomeados: consulte o contrato 6
abaixo.

### Decididos como estão

A auditoria da API encontrou formatos que nenhuma decisão altera. Cada um fica
congelado como está na 1.0, ou fora da promessa onde a tabela acima indica:

| Constatação | Na 1.0 |
|---|---|
| `count`, `aggregate`, `query` e `bulk` compartilham o espaço `/:slug/:id`, então uma linha cuja chave de texto seja uma dessas palavras não pode ser lida por id | Congelado como está |
| Os ids de provedores OAuth são montados em `/auth/<id>` sem verificação de nomes reservados | Congelado como está |
| Três portas de SQL, em que `corabase.sql` ignora a RLS sob o nome mais simples e `sqlAsAdmin` e `getSql(c)` rodam sob ela | Congelado como está |
| Sete opções `storage*` planas ao lado das aninhadas `jobs`, `push`, `mcp` e `history` em `CorabaseBackendOptions` | Congelado como está |
| `setDefaultBackend`, `configureJwt` e `configureAccess` na raiz do servidor | Fora da promessa |
| `_setCorabaseMock` na raiz do servidor | Fora da promessa: um helper de teste, indo para `@corabase/server/testing` |
| Tipos de opções que nada exporta (`RenditionCacheConfig` e outros) | Congelado como está |
| `CorabaseApiError` como interface e como classe ao mesmo tempo | Congelado como está |
| A opção `tables`, que em um lugar significa tabelas escritas pelo desenvolvedor e em outro tabelas compiladas | Congelado como está |
| `@corabase/server/esm-resolve-cache` como ponto de entrada | Fora da promessa |
| `signInWithLinkedin` ao lado de `signInWithGitHub` | Congelado como está |
| `cron.toggleJob(id, enabled)` | Fora da promessa (plano de administração) |
| O cliente adivinhando slugs quando não recebe `tables` | Congelado como está |
| `sort` em `customizeTable` ao lado de `orderBy` em `CollectionPanel` | Congelado como está |
| `FormContext.formex`, que entrega a um campo personalizado o controlador de `@corabase/forms` | Congelado como está |
| `any` nos tipos publicados | Congelado como está |
| `--json` em um pipe seguindo três regras | Uma só regra: JSON com `--json` ou `CORABASE_JSON=1`, nunca porque o stdout é um pipe |
| Comandos com duas grafias (`auth reset-password` e `users reset-password`, `cron` e `cloud cron`) | Congelado como está |
| `ALLOW_REGISTRATION` ao lado de `DISABLE_SELF_REGISTRATION` | Congelados como dois controles: `ALLOW_REGISTRATION=false` ainda admite o primeiro usuário (a janela de bootstrap), `DISABLE_SELF_REGISTRATION=true` não |
| As flags, os códigos de saída e o resultado JSON do `rls-check`; os componentes e props do kit de UI; os nomes de papel dos tokens em `theme.css` | Congelado, ainda sem gate |

## Os contratos versionados

Os valores abaixo são lidos diretamente do código-fonte; trate as referências
de arquivos como a verdade e esta tabela como o mapa.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Contrato | Declarado em | Verificado em | Direção da compatibilidade |
|---|---|---|---|---|
| 1 | intervalo de `corabase` em `corabase.json` | o projeto do usuário | apenas a admissão de deploys do Corabase Cloud: nem a CLI nem um runtime auto-hospedado avaliam o intervalo | o projeto declara quais runtimes ele aceita |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **compatível com versões anteriores** onde o layout permitir — o formato 3 recusa os formatos 1 e 2 |
| 3 | `RUNTIME_CONTRACT_VERSION` | mesmo arquivo | mesmo arquivo | **permanece 1** — o runtime se adapta a cada bundle compilado para 1; apenas um bundle anterior à 0.40 é recusado |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | no boot, contra `cora.schema_meta` | **somente para a frente (forward only)** — um novo runtime migra bancos de dados antigos |
| 5 | `manifest.schemaVersion` | emitido por `cora build` | enviado pelo SDK como `x-corabase-schema` quando configurado | consultivo — identifica contra qual schema um cliente foi compilado |
| 6 | Identificadores derivados do banco de dados | `contracts/derived-names.txt` | `pnpm check:derived-names` | **congelado** — um nome que uma versão emitiu nunca é rederivado |

### 1 — `corabase` no `corabase.json`

Um intervalo semver, lido como `engines` em um `package.json`: quais versões de
runtime este projeto aceita. Nomeado deliberadamente como `corabase` em vez de
`runtime`, porque `runtime` já significa *quem possui o processo* (`managed` |
`custom`) em uma aplicação. Um manifesto
escrito antes da mudança de nome para Corabase diz `rebase`, que continua sendo lido.

### 2 — `BUNDLE_FORMAT_VERSION` (atualmente 3)

O layout em disco de um bundle compilado. Um runtime recusa um bundle cujo
formato seja mais novo que o seu e lê um mais antigo onde o layout permitir, o
que permite à camada gerenciada mover um tenant para uma nova imagem sem que
ninguém precise recompilar seu projeto.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` como um diretório
  único, `entry.admin` para um admin empacotado.
- **2** — `kind: "backend" | "static"`, `entry.static` como uma lista,
  `entry.admin` removido.
- **3** (0.31) — o schema é `entry.tables`, o `backend/schema` compilado, ao lado
  de `entry.resources`, `entry.storage` e `entry.hooks`; `entry.config`,
  `entry.collections` e `entry.usersCollection` foram removidos. **Os formatos 1
  e 2 são recusados, não atualizados**: eles contêm `config/collections`, para os
  quais um runtime que lê `backend/schema` não tem como interpretar, e inicializar
  um deles inspecionaria o banco de dados e serviria uma API diferente. A recusa
  menciona `cora migrate collections-to-tables`; migre o código-fonte e
  recompile. Esta foi a única quebra de compatibilidade com versões anteriores,
  feita junto com o incremento do contrato de runtime abaixo.

**Incremente-o quando** o layout mudar de tal forma que um runtime mais antigo
interprete incorretamente um bundle mais novo. O incremento é o que converte um
"inicializa e não serve nada" em uma recusa de inicialização.

### 3 — `RUNTIME_CONTRACT_VERSION` (atualmente 1)

A versão principal (major) do contrato bundle↔runtime. É distinta da versão do
pacote `@corabase/server`, que pode lançar qualquer quantidade de minors e
patches enquanto esta permanece inalterada.

**Ele permanece em 1 e nunca é incrementado.** O contrato 1 é a promessa de que cada
imagem de runtime executa cada bundle já implantado nela. Quando uma alteração do
framework quebraria um bundle mais antigo em uma imagem mais nova, a imagem se adapta
ao bundle que carrega (lê as versões do próprio bundle e se comporta de acordo); ela
nunca recusa nem coloca em crash loop um bundle compilado para o contrato 1. Uma
alteração que um bundle antigo não consiga suportar é redesenhada até que consiga, ou
usa `BUNDLE_FORMAT_VERSION` para uma mudança de layout, nunca este número.

Sua história explica os dois números que um runtime ainda reconhece. A 0.31 passou
para o contrato 2 com o formato de bundle 3, quando o modelo de schema mudou e o bundle
de cada tenant foi recompilado a partir do código-fonte migrado. A 0.40.0 chamou de 3 o
primeiro contrato do Corabase, quando o lado do banco de dados passou para `cora`. A
0.41.0 recomeçou a numeração do Corabase em 1 para esse mesmo contrato, então um bundle
que diz 3 é lido como 1. Um bundle do contrato 2 foi compilado antes da 0.40, contra um
lado do banco de dados ainda chamado `rebase`, e é o único bundle recusado: a mensagem
orienta seu dono a reconstruí-lo com `cora build`.

### 4 — `AUTH_SCHEMA_VERSION` (atualmente 2)

Gravado em `cora.schema_meta` e comparado no boot. Um runtime **recusa-se a
iniciar** em um banco de dados migrado por uma versão mais recente do framework, em
vez de operar sobre uma estrutura que ele não compreende — durante um rolling
deployment, essa é a diferença entre metade da frota apresentar erros e metade da
frota corromper dados.

A migração para a frente é automática: o `ensureAuthTablesExist` atualiza um banco
de dados mais antigo. Observe que este bloco de migração é deliberadamente
envolvido em `try/catch` e registra logs em vez de lançar exceções — uma
inicialização claudicante é melhor que um crash loop —, portanto **"ele
inicializou" não prova nada**. Cada asserção na suíte de upgrade lê o catálogo ou
os dados reais.

**Incremente-o quando** uma migração não puder ser ignorada por um runtime mais
antigo. Não incremente para uma coluna aditiva e compatível com versões anteriores;
há um exemplo prático desse critério em
`packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Um hash dos descritores de tabelas compilados (`v2:…` desde a 0.31), emitido no
manifesto do bundle e replicado por um SDK gerado no cabeçalho `x-corabase-schema`
(`SCHEMA_VERSION_HEADER`). Ele existe para que a plataforma possa dizer "esta
aplicação foi compilada contra um schema mais antigo" em vez de falhar
misteriosamente na primeira requisição.

O comando `cora generate-sdk` grava o valor em `schema.meta.ts`; passe-o para o
cliente enviá-lo:

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

O backend lê esse cabeçalho a cada requisição de dados. O descompasso (drift)
nunca recusa uma chamada — um SDK com uma versão de schema defasada geralmente
ainda é compatível, e implantar o backend antes do frontend é a ordem normal de
deploy —, mas quando uma requisição falha com um 400 ou 404, o erro carrega o
drift como sua causa:

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Unknown field \"authorName\" on table \"posts\"",
    "cause": {
      "code": "CLIENT_SCHEMA_STALE",
      "clientSchema": "v2:0e1c…",
      "serverSchema": "v2:9ab4…",
      "message": "This client was generated against schema v2:0e1c…; this backend serves v2:9ab4…"
    }
  }
}
```

Assim, uma coluna renomeada é interpretada como "seu SDK está desatualizado, gere-o
novamente", em vez de um campo que seus próprios tipos insistem que existe. Uma
requisição bem-sucedida nunca recebe esse aviso.
`CLIENT_SCHEMA_STALE` é enviado a um SDK 0.43 ou posterior; um chamador mais antigo lê a mesma causa como `SCHEMA_DRIFT`, como sempre (veja abaixo).

Ele cobre **apenas tabelas** — seus descritores compilados, nos quais um hook é
uma flag de presença. O código de um hook ou a edição de uma função não altera o
contrato do cliente e não deve invalidar todos os SDKs gerados. Como a versão 0.31
mudou o hash de coleções para descritores, todo banco de dados carimbado com `v1:`
relata a alteração uma vez, com a revalidação da marcação (ao inicializar o schema
owner ou executar `cora db push`), e todo SDK gerado é interpretado como
desatualizado uma vez.

### Quem está chamando

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Mais três sinais de identificação, nenhum dos quais funciona como barreira (gate)
por si só:

- **`GET /api/meta/schema-version`** não exige autenticação e responde com a
  `schemaVersion` do projeto *e* seu `runtime` (`version` e `contract`). Um job de
  CI comparando seu SDK gerado com um projeto em execução não precisa de
  credenciais, assim como um cliente perguntando com qual runtime está se
  comunicando.
- **`x-corabase-client: js/<version>`** é incluído em cada requisição que o
  `@corabase/client` envia, e como `client` no frame `AUTHENTICATE` do socket de tempo
  real. O servidor o registra e não recusa nada por causa dele. É assim que um servidor
  consegue saber quais SDKs ainda o chamam antes que um formato de transmissão mude;
  uma requisição sem ele vem de um SDK anterior à 0.43 ou de outra coisa.

  Ele também decide qual formato uma resposta tem onde um formato mudou para a 1.0. Um frontend implantado mantém o SDK com que foi compilado enquanto o runtime abaixo dele é atualizado, então um servidor responde com um formato alterado apenas a um SDK que o lê: `js/<version>` igual ou acima de `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` em `@corabase/server`; qualquer prerelease da 0.43 e qualquer release candidate da 1.0 contam). Todos os outros, incluindo um chamador que não envia o header, recebem durante toda a 1.x as respostas de antes da 0.43:

  |   | Um SDK 0.43 ou posterior | Todos os outros |
  | --- | --- | --- |
  | Banco atrás do código (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Um `x-corabase-schema` desatualizado, como `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sem objeto | `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sem arquivo | `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame de socket `error` | `payload.error` é `{ message, code }`; campos de roteamento só no topo | `payload.error` uma string simples sem código, repetida como `error` no topo; `channel` também em `payload` |
  | Frame de socket `ERROR` sobre um canal | `channel` só no topo | `channel` no topo e em `payload` |

  O socket decide pelo `client` do frame `AUTHENTICATE`; um socket que não fez login recebe as respostas de antes da 0.43. Os nomes das requisições não são condicionados: um servidor lê a grafia da 1.0 e a anterior (`limit` e `maxResults`, `after` e `pageToken` numa listagem de storage; `vectorSearch` e `vector_search`, `vectorDistance` e `vector_distance`, `vectorThreshold` e `vector_threshold`, `onConflict` e `on_conflict` na API de dados). O envelope e o frame de erro do socket são publicados como JSON Schemas: `https://corabase.dev/schemas/error-envelope.json` e `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** é incluído em cada requisição para `cora cloud`.
  O formato de rede do plano de controle evolui à frente do que é publicado no
  npm, portanto, ele precisa ser capaz de responder a um cliente antigo com
  `CLI_TOO_OLD` e a versão mínima — o que só pode fazer para um chamador que se
  identifica.

### 6 — Identificadores derivados do banco de dados

Todo nome que este framework infere por conta própria em vez de receber
explicitamente: uma coluna de chave estrangeira, uma restrição (constraint) de
chave estrangeira, uma tabela de junção e suas duas colunas de chave, um tipo enum,
um nome de política, a coluna em `snake_case` correspondente a uma chave de coluna
em `camelCase`. Desde a 0.31, as tabelas são declaradas com `defineTable`, que
deriva exatamente os mesmos nomes que uma collection derivava para um schema
equivalente; o comando `cora migrate collections-to-tables` comprova isso por
projeto, comparando o SQL gerado byte a byte.

> **Um identificador derivado fica congelado no momento em que uma versão o emite.**

Não "congelado até a próxima major" — congelado. O motivo é diferente dos outros
cinco contratos e mais rígido. Aqueles são versionados, então uma incompatibilidade
pode ser *detectada* e recusada. Este não pode: o nome é gravado no banco de dados do
cliente no dia em que ele faz o deploy, e não há marcação de versão em uma coluna.
Todo banco de dados provisionado por qualquer versão já lançada carrega o que quer
que ela tenha derivado, e nenhum código neste repositório pode intervir e renomear
todos eles.

A 0.13 é o exemplo prático. A função `generateForeignKeyName` aprendeu a
singularizar corretamente — `categorie_id` → `category_id`, `addres_id` →
`address_id` —, o que é sem dúvida uma derivação melhor, e isso quebrou todos os
bancos de dados mais antigos que possuíam plurais irregulares. O processo de
boot-ensure migrou a coluna, de modo que os dados sobreviveram; mas o
`schema.generated.ts` versionado no repositório do projeto não sobreviveu, e o
boot falhou devido a uma coluna que existia. Três commits, um novo teste de
integração (seam test) e uma entrada permanente nas notas de atualização, tudo em
troca de um nome de coluna mais bonito pelo qual ninguém havia perguntado.

**Se uma derivação estiver genuinamente errada**, ela é alterada para tabelas
criadas *posteriormente*, resguardada por uma estratégia de nomenclatura registrada
no projeto — nunca retroativamente, e nunca como efeito colateral do aprimoramento
da função subjacente.

**A única substituição legítima** é uma alteração que faça o código concordar com
um nome que o banco de dados *já possui*. O exemplo prático é o truncamento de
identificadores: o Postgres trunca silenciosamente identificadores para 63 bytes,
portanto, um nome de constraint derivado mais longo nunca foi o nome presente no
catálogo — a derivação estava descrevendo um objeto que não existia com aquela
grafia, e o boot-ensure reemitia o `ADD CONSTRAINT` a cada inicialização porque sua
comparação nunca coincidia. Truncar no momento da construção altera o que este
repositório *deriva* e não altera nada do que qualquer banco de dados implantado
*contém*. Esse é o teste a ser aplicado: não "o novo nome é melhor?", mas "algum
banco de dados existente precisa ser alterado?".

O outro caso em que um nome pode mudar é um conjunto de nomes que nunca poderiam
coexistir. Uma regra abrangendo várias operações em uma tabela com 42 bytes ou mais
derivava `<table>_default_admin_write_insert`, `_update` e `_delete`, e os três eram
truncados para os mesmos 63 bytes. O Postgres armazenava apenas uma política,
DELETE, e recusava todos os INSERTs e UPDATEs de administradores. Somente quando os
nomes de uma regra colidem dessa forma é que eles são derivados com o sufixo
priorizado, como `<head>_<hash8>_<op>`. Todo nome que funciona hoje mantém sua grafia.
O próximo boot ou push descarta a política truncada e cria uma política para cada
operação.

A única coisa sempre segura é *reconhecer* um nome antigo para migrá-lo:
`legacyForeignKeyName` existe para ser detectado, nunca para ser gerado, e a linha
de base (baseline) fixa essas detecções também. Remover uma detecção
silenciosamente reverte a migração de qualquer banco de dados que ainda carregue
essa grafia.

**O gate.** `tooling/scripts/derived-names.mts` executa uma fixture de teste de
estresse de nomenclatura — plurais irregulares, terminação em `ss`, um acrônimo, uma
junção a partir de um slug no plural, substituições explícitas, um slug longo o
suficiente para ser truncado — através de ambos os produtores de DDL de schema, e
renderiza cada identificador nomeado por qualquer um deles:

```bash
pnpm check:derived-names
```

Uma linha alterada ou removida falha como quebra de contrato, exibindo a grafia
antiga e a nova lado a lado. Uma alteração puramente aditiva também falha, mas com
a mensagem "regenerate" — para que a linha de base não sofra desvios sem que
ninguém perceba.

Ele também garante que o `cora db push` e o boot-ensure do runtime gerenciado
derivem os *mesmos* nomes, o que é um segundo contrato oculto dentro do primeiro:
eles compilam as mesmas tabelas por meio de códigos diferentes, e um projeto
enviado via push uma vez e inicializado posteriormente não deve acabar com dois
schemas.

## O que *não* está congelado

Dito claramente, para que ninguém deduza uma promessa que nunca foi feita:

- Antes da 1.0, a API TypeScript escrita pelo desenvolvedor — `defineTable` e
  `customizeTable`, opções de `initializeCorabaseBackend`, propriedades do admin, nomes
  de métodos do SDK. A versão 0.31 substituiu collections por tables em uma minor, com
  um codemod que comprova que o SQL gerado não foi alterado. Breaking changes chegam
  em minors e são anunciadas no changelog. A partir da 1.0, os nomes em
  [O que a 1.0 promete](#o-que-a-10-promete) ficam congelados.
- `@corabase/studio` além de `CorabaseStudio` e sua configuração, `@corabase/mcp`,
  `@corabase/inference`, `@corabase/plugin-*` — estes avançam mais rápido e têm menos
  consumidores.
- Qualquer coisa sob o diretório `src/` de um pacote que não seja reexportada a
  partir de seu barrel. O arquivo `packages/client/src/index.ts` traz uma nota
  explicando que sua lista de exportações é cuidadosamente selecionada justamente
  para que uma exportação interna não se torne pública por acidente.
- O schema de banco de dados das *suas* tabelas. Isso pertence a você; o Corabase é
  proprietário apenas do schema `cora`, com `rebase` ao lado depois que um banco
  de dados se muda desse nome (0.40) — o schema de compatibilidade que guarda os
  nomes antigos — e, em um banco de dados provisionado antes da 0.13, do antigo
  schema `auth` até que o boot o desative.

## Os gates que garantem isso

Nada do que foi dito acima é convenção — cada item possui um teste que falha
quando é quebrado:

| Gate | O que ele garante |
|---|---|
| `pnpm verify:corpus` | todos os formatos de bundle já lançados, inicializados no runtime de hoje. As fixtures em `tests/fixtures/bundles/` são **escritas à mão e congeladas** — uma fixture que o builder regenera muda sempre que o builder muda |
| `pnpm verify:selfhost` | um bundle real compilado, empacotado, inicializado e consumido como um navegador faria |
| `upgrade-e2e.test.ts` | schemas antigos de banco de dados (`schema-snapshots/`) encontrados pelo runtime atual |
| `tests/e2e/tests/cli-init-e2e.ts` | um projeto com scaffolding instalado a partir de **tarballs reais**, não de links de workspace |
| `tests/e2e/tests/client-sdk-e2e.ts` | o fluxo do usuário final: registro → login → leituras no escopo de RLS → atualização de token (refresh) → armazenamento → tempo real |
| `pnpm check:derived-names` | cada nome de coluna, restrição, junção, enum e política que o framework deriva — e que o boot e o `db push` os derivem de forma idêntica |
| `pnpm rls:check` | as políticas do schema gerado |
| `pnpm check:api-surface` | cada exportação, e seus membros, dos cinco pacotes que a imagem fornece — `@corabase/server`, `types`, `client`, `common`, `utils` — além de três subcaminhos, `@corabase/server/functions`, `@corabase/server/schema` e `@corabase/common/migrate`, em relação às oito seções de `contracts/server.api.txt`. Estes são os pacotes sobre os quais `infra/docker/entrypoint.mjs` cria symlinks por cima das próprias cópias de um bundle implantado, portanto, remover uma exportação de um deles não gera erro de compilação para ninguém — gera uma falha de inicialização em toda a frota, durante um rollout que ninguém pediu |
| `pnpm check:surfaces` | uma linha de base por superfície pública em `contracts/surfaces/`: `http.txt` (rotas, nomes de consulta, códigos de erro), `wire.txt` (cabeçalhos, cookies, frames de socket, papéis, as funções SQL `cora.*`, prefixos de chaves de API), `cli.txt` (comandos e flags), `config.txt` (chaves de `corabase.json`), `env.txt` (variáveis de ambiente) e `deprecated.txt` (aliases que os editores não conseguem ver), que deve permanecer vazio e falha quando não está. Nas demais, uma remoção falha, localmente e na CI, até ser registrada de propósito; uma adição é gravada no arquivo e gera um aviso na CI. Consulte [Ainda não cobertos por gates](#ainda-não-cobertos-por-gates) |
| `pnpm check:surfaces:exports` | as exportações `.d.ts` compiladas de `@corabase/app`, `cms`, `server-postgres`, `studio` e `ui`, em relação a `contracts/surfaces/exports.txt`, e cada exportação JavaScript dos cinco pacotes que a imagem fornece, incluindo os nomes ocultos em seus tipos, em relação a `runtime-exports.txt`. Aplicada como a anterior. Roda depois do build e recusa um `dist` desatualizado |
| `pnpm test:gates` | os próprios testes dos gates, sobre fixtures — oitenta arquivos, incluindo `check:api-surface` e a verificação de release-bump abaixo — para que um gate que deixe de enxergar o que protege falhe aqui. O `check:api-surface` passou toda a sua vida incapaz de notar um membro desaparecer de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | que o nível de incremento sob o qual uma versão é lançada corresponda ao que o lançamento fez com as linhas de base acima — executado pelo `publish.yml` antes do changelog ser carimbado |
| saas CI | o plano de controle construído contra a branch `main` deste repositório, em seus próprios pushes e execuções noturnas (nightly) |

**Grave uma fixture de bundle e um snapshot de schema uma vez por lançamento.** O
valor de ambos os corpora reside inteiramente em quão longe no passado o mais
antigo deles alcança, e nenhum deles pode ser preenchido retroativamente depois.

### Ainda não cobertos por gates

A tabela acima é o que está garantido. Estas são as partes da política que nada
garante ainda, listadas para que ninguém veja nelas uma promessa:

- **As linhas de base das superfícies fixam nomes, não formatos.** `check:surfaces` e
  `check:surfaces:exports` falham quando um nome some do formato de transmissão HTTP, da
  CLI, do `corabase.json`, das variáveis de ambiente ou das exportações dos pacotes de
  administração. Uma alteração no corpo de uma resposta ainda só é detectada por uma
  suíte de e2e que por acaso o leia, exceto o envelope de erro e o frame de erro do
  socket, que têm um JSON Schema. O que um comando da CLI imprime com `--json` quando dá
  certo e as colunas das tabelas `cora` também não têm linha de base.
- **`data:stage` e o `admitScopes` de `defineFunction` são experimentais.** Eles servem à fila
  de revisão, que ainda não foi publicada, e ainda podem ser renomeados.
- **Correções chegam apenas à minor mais recente.** Nenhuma minor mais antiga recebe
  correções, incluindo as de segurança. A janela de depreciação é a regra dos dois
  lançamentos em [O que a 1.0 promete](#o-que-a-10-promete).
- **Um lançamento no CI não registra nenhum dos dois corpora.** O fluxo de
  publicação não grava nenhuma fixture de bundle nem snapshot de schema; apenas o
  script de lançamento local tenta fazer isso, e ele emite um aviso em vez de parar
  quando não consegue. As versões 0.18 a 0.21 não possuem nenhum snapshot de
  projeto registrado.

## Alterando um contrato

1. Decida qual dos seis contratos é afetado. A maioria das alterações não se
   enquadra em nenhum deles — mas "nenhum dos seis" não significa "isento de
   controvérsias". Remover ou renomear uma exportação de `@corabase/server`, ou um
   membro de uma delas, não afeta nenhum dos seis e é a alteração mais perigosa em
   todo o repositório, pois o código que ela quebra já está compilado e não será
   recompilado. `pnpm check:api-surface` é o que garante essa barreira, e
   [O que a 1.0 promete](#o-que-a-10-promete) diz quais nomes estão congelados.
2. Adicione primeiro uma fixture ou snapshot para o formato **antigo** e confirme
   que ela passa.
3. Faça a alteração e incremente a constante.
4. Confirme que a fixture antiga continua passando, ou que agora falha *com a
   mensagem de que o usuário precisaria*. Ambos são resultados válidos; o silêncio
   não é.
5. Para o contrato 3, planeje a recompilação de cada bundle implantado antes de
   fazer o merge.
6. O contrato 6 é a exceção aos passos 3 e 4: não há constante para incrementar e
   não há versão para recusar, pois uma coluna não traz marcação de versão. O passo
   que os substitui é decidir não fazer a alteração — consulte a seção acima para
   entender como é a alternativa.

## Relacionado

- [Atualizando](/docs/upgrading/) — o que realmente quebrou, lançamento a lançamento
- [Changelog](/docs/changelog/) — todas as alterações, incluindo as que não quebraram nada
- [Runtime e Bundles](/docs/architecture/runtime-and-bundles/) — contrato 3 — o formato de bundle contra o qual um projeto implantado já foi compilado
