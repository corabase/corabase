---
sourceHash: 3755a6df7682eba2
slug: pt/docs/compatibility-contracts
title: Contratos versionados
description: Os seis contratos versionados entre um projeto Corabase, seu bundle, o runtime e seu banco de dados — o que cada número significa, como um descompasso falha e quando ele é incrementado.
---

Os seis contratos de [Compatibilidade](/docs/compatibility/#the-versioned-contracts), um a um:
o que cada número significa, o que acontece quando os dois lados não coincidem e quando ele é
incrementado.

## 1 — `corabase` no `corabase.json`

Um intervalo semver, lido como `engines` em um `package.json`: quais versões de
runtime este projeto aceita. Nomeado deliberadamente como `corabase` em vez de
`runtime`, porque `runtime` já significa *quem possui o processo* (`managed` |
`custom`) em uma aplicação. Um manifesto
escrito antes da mudança de nome para Corabase diz `rebase`, que continua sendo lido.

## 2 — `BUNDLE_FORMAT_VERSION` (atualmente 3)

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

## 3 — `RUNTIME_CONTRACT_VERSION` (atualmente 1)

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

## 4 — `AUTH_SCHEMA_VERSION` (atualmente 3)

Gravado em `cora.schema_meta` e comparado no boot. Um runtime **recusa-se a iniciar** em um banco de dados migrado por uma versão mais recente do framework, em vez de operar sobre uma estrutura que ele não compreende — durante um rolling deployment, essa é a diferença entre metade da frota apresentar erros e metade da frota corromper dados. Um runtime que já está em execução quando um mais novo migra o banco continua servindo: `/health` fica em 200 e diz `notices: ["auth_schema_newer"]`. Outros dois avisos nomeiam o estado do próprio banco de dados: `database_read_only` e `database_disk_full`.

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

## 5 — `manifest.schemaVersion`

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

Mais três sinais de identificação, nenhum dos quais funciona como barreira (gate)
por si só:

- **`GET /api/meta/schema-version`** não exige autenticação e responde com a
  `schemaVersion` do projeto *e* seu `runtime` (`version` e `contract`). Um job de
  CI comparando seu SDK gerado com um projeto em execução não precisa de
  credenciais, assim como um cliente perguntando com qual runtime está se
  comunicando.
- **`x-corabase-client: js/<version>`** é incluído em cada requisição que o
  `@corabase/client` envia, e como `client` no frame `AUTHENTICATE` do socket de tempo
  real. O servidor não recusa nada por causa dele. É assim que um servidor
  consegue saber quais SDKs ainda o chamam antes que um formato de transmissão mude;
  uma requisição sem ele vem de um SDK anterior à 0.43 ou de outra coisa.

  Ele também decide qual formato uma resposta tem onde um formato mudou para a 1.0. Um frontend implantado mantém o SDK com que foi compilado enquanto o runtime abaixo dele é atualizado, então um servidor responde com um formato alterado apenas a um SDK que o lê: `js/<version>` igual ou acima de `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` em `@corabase/server`; qualquer prerelease da 0.43 e qualquer release candidate da 1.0 contam). Todos os outros, incluindo um chamador que não envia o header, recebem durante toda a 1.x as respostas de antes da 0.43. Isto é o que ele cobre:

  |   | Um SDK 0.43 ou posterior | Todos os outros |
  | --- | --- | --- |
  | Banco atrás do código (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Um `x-corabase-schema` desatualizado, como `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sem nomear um objeto | envelope `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sem nomear um arquivo | envelope `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame de socket `error` | `payload.error` é `{ message, code }`; campos de roteamento só no topo | `payload.error` uma string simples sem código, repetida como `error` no topo; `channel` também em `payload` |
  | Frame de socket `ERROR` sobre um canal | `channel` só no topo | `channel` no topo e em `payload` |

  O socket decide pelo `client` do frame `AUTHENTICATE`; um socket que não fez login recebe as respostas de antes da 0.43. Os nomes das requisições não são condicionados: um servidor lê a grafia da 1.0 e a anterior (`limit` e `maxResults`, `after` e `pageToken` numa listagem de storage; `vectorSearch` e `vector_search`, `vectorDistance` e `vector_distance`, `vectorThreshold` e `vector_threshold`, `onConflict` e `on_conflict` na API de dados). O envelope e o frame de erro do socket são publicados como JSON Schemas: `https://corabase.dev/schemas/error-envelope.json` e `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** é incluído em cada requisição para `cora cloud`.
  O formato de rede do plano de controle evolui à frente do que é publicado no
  npm, portanto, ele precisa ser capaz de responder a um cliente antigo com
  `CLI_TOO_OLD` e a versão mínima — o que só pode fazer para um chamador que se
  identifica.

## 6 — Identificadores derivados do banco de dados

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

Dois nomes desse tipo estão em todo banco com colunas de busca: `rebase_search_text` e `rebase_search_unaccent`, funções em `public` que as próprias expressões das colunas chamam. Elas mantêm esses nomes.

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

## Relacionado

- [Compatibilidade](/docs/compatibility/) — o que a 1.0 promete, e o que não está congelado
- [Gates de compatibilidade](/docs/compatibility-gates/) — os testes que sustentam estes contratos
- [Runtime e Bundles](/docs/architecture/runtime-and-bundles/) — como um bundle e um runtime se encontram
