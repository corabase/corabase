---
sourceHash: 949cde2490653c77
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
| REST API + SDK gerado | Estável | Rotas, nomes de consulta, cabeçalhos e cookies têm uma linha de base (`contracts/surfaces/http.txt` e `wire.txt`; uma remoção faz a CI falhar; consulte [Os gates que garantem isso](/docs/compatibility-gates/)); o `client-sdk-e2e` conduz o fluxo cadastro → login → leituras no escopo de RLS → atualização de token (refresh) → armazenamento → tempo real (realtime) de ponta a ponta |
| Autenticação — e-mail/senha, OAuth, OIDC, magic link, código de uso único | Estável | Doze provedores OAuth inclusos. O schema de autenticação é um contrato versionado, carimbado e verificado no boot |
| Autenticação — MFA (TOTP) | Beta | Registro, verificação e recuperação funcionam e são testados. A rotação de chaves está implementada para a chave de criptografia, e um administrador redefine o fator de um usuário bloqueado nas ações de usuário do Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Estável | A peça fundamental do produto. O comando `pnpm rls:check` audita um banco de dados ativo em relação a quinze verificações, e a suíte de e2e de RLS é executada a cada push |
| Armazenamento (Storage) | Estável | Local, S3 e GCS. Negação por padrão (default-deny) em produção desde a 0.17.0, e o scaffolding inclui um hook de autorização |
| Tempo real (Realtime) | **Beta** | Cada frame é uma leitura sob o próprio escopo RLS de seu assinante. Os sockets de um usuário em uma lista compartilham essa leitura, e uma lista filtrada por uma coluna da linha (`where owner == me`) só é consultada quando uma escrita puder atingi-la: 5.000 usuários, cada um observando suas próprias linhas, custam **uma** leitura por escrita, ~305 ms para entrega (medido, `tooling/scripts/bench-realtime-fanout.mts`). O limite é uma lista que apenas o RLS restringe: uma leitura por usuário distinto por escrita; portanto, 5.000 usuários na mesma lista não filtrada geram 5.000 leituras e ~2,6 s para o fan-out terminar. Correto em qualquer escala; filtre pela coluna que a política lê para manter em uma leitura. Uma lista cuja leitura falha é lida de novo até responder, e listas, canais e presença se recuperam sozinhos depois de uma reinicialização do banco de dados ou de um servidor |
| Busca vetorial (pgvector) | Beta | Toda coluna vetorial recebe um índice HNSW para distância de cosseno por padrão, ajustável por coluna via `col.vector({ dimensions, index })` (método, distâncias, parâmetros de construção) ou desativado, o que mantém uma varredura exata. O pgvector não pode indexar uma coluna com mais de 2.000 dimensões, portanto, essas ficam sem índice e realizam varredura |
| Sincronização offline | Beta | As escritas na fila carregam chaves de idempotência que o servidor respeita, e esperam durante interrupções, recargas e um login expirado. Os testes do cliente executam sequências aleatórias de abas, interrupções e trocas de conta contra um modelo em que nenhuma escrita pode se perder, ser duplicada ou ser enviada como outra pessoa. Conflitos são last-write-wins (última escrita vence) por campo, a menos que o aplicativo passe `onConflict` |
| Histórico de entidades | Estável | Baseado em snapshots, validado por sua própria suíte de testes. Um chamador vê as entradas da linha armazenada agora, não as de uma linha anterior com a mesma chave |
| Functions e crons | Estável | O ponto de entrada portátil (`@corabase/server/functions`) é um contrato versionado com sua própria seção de superfície de API |
| Servidor MCP + agent skills | Beta | O `@corabase/mcp` executa via stdio: cinquenta e três ferramentas, autenticação bearer por projeto, ferramentas destrutivas recusam alvos não locais a menos que haja consentimento explícito. Desde a 0.21, o servidor também pode montar um endpoint remoto `/mcp` — OAuth 2.1, dezessete ferramentas de dados (as quatro para apps salvos são experimentais), cada chamada sob o próprio RLS da pessoa autenticada — desativado a menos que `CORABASE_MCP_ENABLED=true`, e apenas para Postgres |
| Studio (SQL, schema, RLS, API explorer) | Beta | Usado diariamente em projetos reais. O branching está presente no pacote OSS e foi deliberadamente não exposto no Corabase Cloud, pois mover uma implantação em execução para uma branch ainda não tem um fluxo definido |
| CMS + painel de administração | Beta | Completo para CRUD, relações, campos de armazenamento e funções (roles). **A tabela de dados não possui semântica de grade (grid)** — sem `role`, sem `aria-rowindex`, `tabIndex` removido — de modo que usuários de teclado e leitores de tela não conseguem operar a visualização principal. Sem rascunhos, sem conteúdo por localidade (per-locale), sem rich text em blocos |
| Banco de desenvolvimento gerenciado PGlite | Beta | `cora dev` com configuração zero, sem Docker. Uma sessão por vez, logo as requisições são serializadas e a concorrência não pode ser reproduzida contra ele; comandos baseados no Atlas (`db push`, `generate`, `migrate`) planejam contra um segundo PGlite descartável iniciado para o comando; o `db branch` não funciona nele e informa isso |
| Helm chart | Beta | Renderiza a topologia de processos divididos e é publicado no registro OCI a cada lançamento. O padrão continua sendo um único contêiner |
| `@corabase/firebase` | Experimental | Firestore como uma fonte que o painel de administração lê diretamente, ao lado das tabelas do backend: `defineFirestoreCollection` em `frontend/src/cms`, passado como `externalCollections`. Sem RLS, sem interface SQL; o conjunto de recursos do Postgres não é transferido. O driver do Firestore ignora grupos de filtros `or(...)`/`and(...)`, portanto, uma consulta que use um deles lê todas as linhas permitidas pelos seus filtros simples |
| Corabase Cloud | **Beta** | Ativo, executando tenants reais, liberado em lotes. Sem autoatendimento (self-serve) |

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

**O que a coluna dos itens congelados não nomeia está fora da promessa.** A última coluna nomeia o que um leitor poderia tomar por congelado e não é. Não é uma lista completa. O que está fora funciona e está documentado onde deve ser usado, e pode mudar em uma minor, com uma entrada no changelog.

| Superfície | Congelado | Fora da promessa |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` e seus builders, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, os hooks de tabela, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | As constantes de marca, os reescritores `LEGACY_*` |
| Funções (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, os helpers de autenticação `get*`, `has*`, `is*` e `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Os detalhes internos de `HonoEnv` |
| Raiz do servidor (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, as factories de provedores OAuth, `createCustomAuthAdapter`, os controladores de armazenamento, `createEmailService`, a API de jobs, os tipos das ferramentas MCP | O contrato do driver (indo para `@corabase/server/driver`), os helpers de teste (indo para `@corabase/server/testing`), o código de bundle, boot, pod, métricas e probes |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Os helpers da CLI, as tabelas de autenticação do drizzle, os detalhes internos de CDC e branching |
| HTTP | Rotas de autenticação; rotas de dados (list, query, count, `aggregate`, get com `ETag`, create, update com `If-Match`, delete, bulk, batch, nested, o `refresh` de uma view); rotas de armazenamento; funções e RPC; frames de tempo real; `/health`, `/livez`, JWKS; o envelope de erro REST e `{data, meta}` | As rotas assim marcadas em [As rotas HTTP, caminho por caminho](#as-rotas-http-caminho-por-caminho); os frames de socket do Studio; o texto de qualquer `message` |
| Entregas de webhooks | Os cabeçalhos `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` e `X-Webhook-Signature` (`sha256=` e o HMAC-SHA256 hexadecimal do corpo bruto); no corpo, `type`, `table`, `record`, `old_record`, `schema` e `timestamp` | Quantas vezes uma entrega é tentada, e quando |
| SDK do cliente (`@corabase/client`) | `createCorabaseClient` e suas opções, o CRUD de tabelas e o query builder, `listen` e `observe`, o núcleo de autenticação (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, a sessão), o armazenamento, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, a configuração offline e o `database.types.ts` gerado | O plano de administração (usuários, chaves, backups, schema, cron), os helpers de Apple JS, `@corabase/codegen` e os [membros marcados assim nos tipos](#membros-fora-da-promessa) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` e seus tipos de opções, os hooks de linhas (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, os componentes de formulário e de detalhe de registro, as ações integradas, um único mecanismo de slots, um único `FieldProps`, `CorabasePlugin`, as cinco funções do plugin do Vite | Os objetos de contexto (use os hooks `use*`), `cms-types` como pacote, `forms`, `app/debug`, os apps salvos |
| Kit de UI (`@corabase/ui`) | Cerca de 45 componentes (nomes e props), `cls`, `ErrorBoundary`, `iconSize`, os nomes de papel dos tokens | As classes geradas, os mixins, os ícones por nome, os gráficos, os detalhes internos de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` e suas flags documentadas | Qualquer outro comando, documentado ou não: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` e os demais |
| Configuração e ambiente | As chaves de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), os caminhos fixos do projeto, as variáveis de ambiente públicas, todas as que a documentação descreve (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` com `S3_*` e `GCS_*`, `SMTP_*` e outras; a lista é `tooling/scripts/env-registry.mjs`), o schema `cora`, os papéis `cora_user`, `cora_admin` e `cora_admin_request`, os cabeçalhos `x-corabase-*` | As variáveis internas dessa lista: a infraestrutura `CORABASE_*` não documentada |

#### Membros fora da promessa

Um objeto que você tem em mãos pode ter um membro que existe para os nossos próprios pacotes.
Esses são marcados com `@outsidePromise` nos tipos, e qualquer versão pode mudá-los:

<!-- outsidePromise -->
- `auth.handleUnauthorized`: a resposta do próprio cliente a um 401. Defina a sua com
  `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken`: entre o painel administrativo e a plataforma que o
  hospeda.
- `auth.stopAutoRefresh`: parte de `client.close()`. Para não ter nenhuma renovação agendada
  do token, crie o cliente com `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient`: a classe por trás de `client.ws`. O que se promete de
  `client.ws` é o tipo `CorabaseWebSocket`: `state`, `onStateChange`, `on`, `disconnect` e
  `authenticate`.
- `AuthRepository`: o que um driver de banco de dados implementa para as rotas de
  autenticação. Um hook de autenticação que recebe um deles pode contar com os membros que
  `AuthHookRepository` nomeia: encontrar, criar e alterar uma conta, seus papéis, e encerrar
  suas sessões.
- `DataDriver.key`, `DataDriver.initialised`, `DataDriver.listenCollection`,
  `DataDriver.listenOne`, `DataDriver.subscribeToExternalChanges`, `DataDriver.saveMany`,
  `DataDriver.updateMany`, `DataDriver.updateWhere`, `DataDriver.deleteWhere`,
  `DataDriver.refreshView`, `DataDriver.delete`, `DataDriver.deleteAll`,
  `DataDriver.updateRelationPivot`, `DataDriver.deleteMany`, `DataDriver.batchWrite`,
  `DataDriver.recordingOutcome`, `DataDriver.checkUniqueField`, `DataDriver.count`,
  `DataDriver.readTogether`, `DataDriver.sql`, `DataDriver.scanStoredRows`,
  `DataDriver.scanOtherTables`, `DataDriver.serveStoredRows`,
  `DataDriver.isFilterCombinationValid`, `DataDriver.currentTime`,
  `DataDriver.delegateToCMSModel`, `DataDriver.cmsToDelegateModel`,
  `DataDriver.needsInitTextSearch`, `DataDriver.restFetchService`,
  `DataDriver.checksRowPreconditions`: entre o servidor e o driver dele. Uma função ou um
  hook que recebe um driver pode contar com `fetchCollection`, `fetchOne`, `save` e `admin`.
  Para contar, alterar ou excluir linhas de outra forma, um hook tem `context.data`, uma
  função tem `getSql(c)`, e os dois têm `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`, `QueuedMutation.parts`,
  `QueuedMutation.rollback`, `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`, `PendingMutation.rollback`,
  `PendingMutation.schemaVersion`, `PendingMutation.sent`, `PendingMutation.unservedSince`,
  `MutationRollback`: como a fila offline reproduz uma gravação. Um `OfflineStore` seu
  guarda cada entrada inteira e a devolve como estava.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`, `DatabaseAdapter.finalizeSecurityPosture`,
  `DatabaseAdapter.getAdmin`, `DatabaseAdapter.holdProvisioningLock`,
  `DatabaseAdapter.initializeAuth`, `DatabaseAdapter.initializeDriver`,
  `DatabaseAdapter.initializeHistory`, `DatabaseAdapter.initializeRealtime`,
  `DatabaseAdapter.initializeWebsockets`, `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection`: entre o servidor e o driver dele. O que
  `createPostgresAdapter()` retorna vai inteiro na opção `database`, e você pode chamar o
  `ensureTableSchema` dele antes de abrir o driver por conta própria.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`, `DatabaseAdmin.probe`,
  `DatabaseAdmin.runSqlScript`, `DatabaseAdmin.sampleHealth`,
  `DatabaseAdmin.syncCompatibilitySchema`: o que o servidor e o Studio pedem ao banco de
  dados. Em `driver.admin` você pode contar com `executeSql`, `createBranch`,
  `listBranches`, `getBranchInfo`, `diffBranch`, `mergeBranch` e `deleteBranch`.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider`: como um driver é aberto e
  como ele serve o tempo real. Um transporte de tempo real seu é um `ChannelBus`.
- `ApiKeyStore`, `CronStore`: as tabelas do próprio servidor com as chaves de API e as
  execuções de cron. Para gerenciá-las, use o cliente e a CLI.
- `HistoryService`: o que um driver implementa para o histórico de linhas, e o que
  `backend.history.historyService` é. Para ativar o histórico, use a opção `history`.
- `base64Of`, `bytesOf`, `BYTES_TAKEN`: como o servidor e o seu driver leem e escrevem
  um `bytea`, exportados por `@corabase/server`. No seu próprio código,
  `Buffer.from(value, "base64")` e `buffer.toString("base64")` fazem o mesmo.
- `NavigationViewInternal`, `NavigationViewRowInternal`, `NavigationViewCollectionInternal`,
  `NavigationViewRowCustomInternal`: como o painel administrativo lê os próprios endereços.
  Para abrir uma linha a partir do seu código, use `useSidePanel()`.
- `PostgresDriverInternals.registry`, `PostgresDriverInternals.provisioned`,
  `PostgresDriverInternals.rls`, `PostgresDriverInternals.adminPoliciesLive`,
  `PostgresDriverInternals.adminRequestPoliciesLive`,
  `PostgresDriverInternals.managedTables`,
  `PostgresDriverInternals.unprotectedTables`,
  `PostgresDriverInternals.rlsEnforcement`,
  `PostgresDriverInternals.provisionCdcForTables`,
  `PostgresDriverInternals.exposedInternalTables`,
  `PostgresDriverInternals.exposedInternalRevokes`,
  `PostgresDriverInternals.onTablesRefreshed`,
  `PostgresDriverInternals.withholdUnprotectedTables`: o que o driver do
  Postgres guarda para a própria inicialização. `db`, `readDb`, `realtimeService`, `driver` e
  `poolManager`, que `openPostgresDriver()` entrega junto deles, estão dentro da promessa.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions`:
  como as partes do driver do Postgres trabalham entre si.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence`: entre as
  rotas do servidor e o driver dele.
- `RowTableCellProps.notice`: entre as células da tabela do próprio painel.
<!-- /outsidePromise -->

Se você implementa um desses tipos, um driver ou um armazenamento, qualquer minor pode adicionar
um membro que você terá de escrever.

#### Tipos que você mesmo implementa

Estes estão dentro da promessa, e quem os implementa é o seu código. Até a 2.0, um membro que
adicionarmos a um deles, ou ao que os métodos deles retornam, é opcional, então o que você
escreveu continua compilando:

<!-- implemented -->
- `AuthAdapter`, para [o seu próprio login](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, o `userManagement` de um `AuthAdapter`
- `StorageController`, para [um armazenamento de arquivos seu](/docs/backend/storage/)
- `EmailService`, o `email` de um substituto de `corabase` nos seus testes
- `RateLimitStore`, o `store` da opção `rateLimit`
- `ChannelBus`, para [um transporte de tempo real](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, para [o banco de dados offline](/docs/sdk/offline/)
- `AuthStorage`, onde o cliente guarda a sessão
<!-- /implemented -->

#### As rotas HTTP, caminho por caminho

Um caminho que termina em `/*` vale por si mesmo e por tudo abaixo dele, e decide o mais longo que corresponder. Toda rota que o servidor registra cai em um destes, e um teste compara a tabela com `contracts/surfaces/http.txt`.

| Caminho | Na 1.0 | Por que está fora |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Congelado | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Congelado | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | Fora | Chaves de API pessoais, e o histórico de linhas com sua reversão: seus campos ainda são escritos em snake_case |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | Fora | Chamadas pela plataforma de hospedagem |
| `/api/admin/*` | Fora | As rotas próprias do painel de administração e do Studio |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | Fora | Onde ficavam estas rotas de administração antes de passarem para `/api/admin` |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | Fora | Descrevem o projeto para ferramentas e pessoas. As rotas no documento OpenAPI estão congeladas onde esta tabela diz isso; a forma do próprio documento, não |
| `/api/push/*` | Fora | Ainda não definido |
| `/metrics/*` | Fora | Os nomes e rótulos das métricas seguem o que é medido |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | Fora | Seguem o Model Context Protocol e seu padrão de login |

#### Congelado como responde hoje

Algumas respostas congeladas diferem entre si. Ficam como estão:

- Uma criação responde 201. As escritas bulk e batch respondem 200, porque uma delas pode criar, atualizar e ignorar linhas.
- Excluir uma linha responde 204. Excluir um arquivo, uma sessão ou várias linhas responde 200 com um corpo. Confie no status: o texto de `message` não é prometido.
- `PUT` em uma rota de dados funciona como `PATCH` e responde com o cabeçalho `Deprecation: true`. É mantido até a 2.0.
- O login de dispositivo responde `authorization_pending`, `slow_down` e os demais códigos da RFC 8628 em minúsculas, como o padrão os escreve.
- Os frames de socket são para o SDK. Alguns ainda dizem `COLLECTION`, e um erro sobre um campo ou um valor, também via HTTP, nomeia a tabela em `details.collection`.

Antes da 1.0, cada barrel é reduzido a esses nomes, e cada superfície congelada recebe uma linha de base aplicada, de modo que uma remoção faça a CI falhar (consulte [Os gates que garantem isso](/docs/compatibility-gates/)).

### Depreciação: dois lançamentos para cada remoção

Um nome congelado só sai depois de uma depreciação. Isso acontece em três passos:

1. **O nome novo chega e o antigo fica, como alias.** Os dois fazem a mesma coisa. A declaração antiga é marcada com `@deprecated` e indica o substituto, para que o seu editor a risque, e o changelog a lista em Deprecated.
2. **O alias avisa uma vez.** O primeiro uso em um processo registra um aviso que indica o substituto. Um tipo não tem uso a registrar, então ali a marca do editor é o único sinal.
3. **O alias sai, no mínimo na próxima minor antes da 1.0, e na 2.0 para tudo o que está congelado.** Um nome nunca é depreciado e removido no mesmo lançamento. O que ainda estiver depreciado quando a 1.0 for lançada fica até a 2.0.

O que um nome *significa* também não muda: um comportamento novo recebe um nome novo. Para o que está fora da promessa, os mesmos passos são o costume e não a promessa.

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
em linhas existentes, nomes derivados) nunca são renomeados: consulte o
[contrato 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### Decididos como estão

A auditoria da API encontrou formatos que nenhuma decisão altera. Cada um fica
congelado como está na 1.0, ou fora da promessa onde a tabela acima indica:

| Constatação | Na 1.0 |
|---|---|
| `count`, `aggregate`, `query` e `bulk` compartilham o espaço `/:slug/:id`, então uma linha cuja chave de texto seja uma dessas palavras não pode ser lida por id | Congelado como está |
| Os ids de provedores OAuth são montados em `/auth/<id>` sem verificação de nomes reservados | Congelado como está |
| Um canal realtime (broadcast, presença, histórico retido) é aberto a todo cliente que saiba nomeá-lo | Congelado como padrão. Regras sobre quem pode entrar podem ser adicionadas na 1.x, para os projetos que as pedirem |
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

Como cada um se comporta, e quando é incrementado, está em
[Contratos versionados](/docs/compatibility-contracts/).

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

## Relacionado

- [Contratos versionados](/docs/compatibility-contracts/) — os seis contratos um a um, e quando cada um é incrementado
- [Gates de compatibilidade](/docs/compatibility-gates/) — os testes que sustentam esta página, e como alterar um contrato
- [Atualizando](/docs/upgrading/) — o que realmente quebrou, lançamento a lançamento
- [Changelog](/docs/changelog/) — todas as alterações, incluindo as que não quebraram nada
- [Runtime e Bundles](/docs/architecture/runtime-and-bundles/) — contrato 3 — o formato de bundle contra o qual um projeto implantado já foi compilado
