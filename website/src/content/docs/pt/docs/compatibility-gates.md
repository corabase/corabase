---
sourceHash: eddafdad8be403f3
slug: pt/docs/compatibility-gates
title: Gates de compatibilidade
description: Os testes que sustentam o que o Corabase promete entre versões, o que nenhum teste sustenta ainda e os passos para alterar um contrato versionado.
---

Os testes que sustentam o que [Compatibilidade](/docs/compatibility/) promete, e os passos para
alterar um contrato. Esta página é para quem trabalha no próprio Corabase.

Nenhuma das promessas em [Compatibilidade](/docs/compatibility/) é uma convenção — cada uma tem um teste que falha quando ela é quebrada:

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
| `pnpm check:surfaces` | uma linha de base por superfície pública em `contracts/surfaces/`: `http.txt` (rotas, nomes de consulta, códigos de erro), `wire.txt` (cabeçalhos, cookies, frames de socket, entregas de webhooks, papéis, as funções SQL `cora.*`, prefixos de chaves de API), `cli.txt` (comandos e flags), `config.txt` (chaves de `corabase.json`), `env.txt` (variáveis de ambiente), `sdk.txt` (o cliente: cada membro alcançável a partir do que `@corabase/client` exporta, em qualquer profundidade, com seus parâmetros, opções e respostas), `authoring.txt` (o mesmo para o código do backend: `corabase`, o que uma função, um hook, um cron e um job recebem, os construtores de schema) e `deprecated.txt` (aliases que os editores não conseguem ver), que deve permanecer vazio e falha quando não está. Nas demais, uma remoção falha, localmente e na CI, até ser registrada de propósito; uma adição é gravada no arquivo e gera um aviso na CI. Consulte [Ainda não cobertos por gates](#ainda-não-cobertos-por-gates) |
| `pnpm check:surfaces:exports` | as exportações `.d.ts` compiladas de `@corabase/app`, `cms`, `server-postgres`, `studio` e `ui`, em relação a `contracts/surfaces/exports.txt`, e cada exportação JavaScript dos cinco pacotes que a imagem fornece, incluindo os nomes ocultos em seus tipos, em relação a `runtime-exports.txt`. Aplicada como a anterior. Roda depois do build e recusa um `dist` desatualizado |
| `pnpm check:surfaces:recorded` | a forma do que um servidor em execução responde, gravada sobre PGlite: `responses.txt` (chaves e tipos JSON das respostas HTTP e dos frames de socket, para um SDK anterior à 0.43 e outro a partir dela), `cli-json.txt` (o que um comando imprime com `--json` quando dá certo) e `cora-tables.txt` (as tabelas e colunas do schema `cora`, fixadas porque um servidor mais antigo pode estar em execução no mesmo banco). Uma chave que some ou muda de tipo falha; uma nova passa até ser gravada. `pnpm test` executa os mesmos três testes. Consulte [Ainda não cobertos por gates](#ainda-não-cobertos-por-gates) |
| `pnpm test:gates` | os próprios testes dos gates, sobre fixtures — oitenta e quatro arquivos, incluindo `check:api-surface` e a verificação de release-bump abaixo — para que um gate que deixe de enxergar o que protege falhe aqui. Um deles, `compatibility.test.mjs`, compara as tabelas de [Compatibilidade](/docs/compatibility/) com as linhas de base acima. O `check:api-surface` passou toda a sua vida incapaz de notar um membro desaparecer de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | que o nível de incremento sob o qual uma versão é lançada corresponda ao que o lançamento fez com as linhas de base acima — executado pelo `publish.yml` antes do changelog ser carimbado |
| saas CI | o plano de controle construído contra a branch `main` deste repositório, em seus próprios pushes e execuções noturnas (nightly) |

**Grave uma fixture de bundle e um snapshot de schema uma vez por lançamento.** O
valor de ambos os corpora reside inteiramente em quão longe no passado o mais
antigo deles alcança, e nenhum deles pode ser preenchido retroativamente depois.

## Ainda não cobertos por gates

A tabela acima é o que está garantido. Estas são as partes da política que nada
garante ainda, listadas para que ninguém veja nelas uma promessa:

- **As formas gravadas param onde a gravação para.**
  `check:surfaces:recorded` compara as respostas de um cenário fixo, então nada segura uma
  chave que só aparece em um caso que o cenário não alcança. `/mcp`, o fluxo `/api/oauth`,
  os uploads retomáveis, o login por um provedor e `/metrics` não estão nele, nem a maior
  parte de `/api/admin`. `cli-json.txt` lista os comandos que não grava, entre eles a
  maioria de `cora cloud`.
- **O nível de incremento de um lançamento não lê `sdk.txt` nem `authoring.txt`.** Ali uma linha
  é uma assinatura inteira, então um argumento opcional novo a altera do mesmo jeito que uma
  quebra. Quem registra uma linha alterada decide qual das duas é, e escreve a entrada
  `### Breaking` quando é uma quebra.
- **`data:stage` e o `admitScopes` de `defineFunction` são experimentais.** Eles servem à fila
  de revisão, que ainda não foi publicada, e ainda podem ser renomeados.
- **Correções chegam apenas à minor mais recente.** Nenhuma minor mais antiga recebe
  correções, incluindo as de segurança. A janela de depreciação é a regra dos dois
  lançamentos em [O que a 1.0 promete](/docs/compatibility/#what-10-promises).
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
   [O que a 1.0 promete](/docs/compatibility/#what-10-promises) diz quais nomes estão congelados.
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
   que os substitui é decidir não fazer a alteração — consulte
   [6 — Identificadores derivados do banco de dados](/docs/compatibility-contracts/#6--derived-database-identifiers)
   para entender como é a alternativa.
