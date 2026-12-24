---
sourceHash: a16e97961a03359f
slug: pt/docs/cli/migrations
title: "Migrações"
sidebar_label: "Migrações"
description: "Escrever uma alteração de schema em um arquivo SQL, revisá-la e aplicá-la em produção: cora db generate, cora db migrate, a baseline de um banco que o Corabase já preparou, e renomear uma coluna sem perder os dados dela."
---

Em produção, o melhor é que uma alteração em uma tabela seja um arquivo SQL que alguém leu. Esta página tem os
comandos que escrevem e aplicam esses arquivos. Para as outras formas de uma alteração chegar ao PostgreSQL,
veja [Geração de schema](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

Gera arquivos de migração SQL a partir das alterações de schema:

```bash
cora db generate
```

**O que ele faz:**
- Compara o schema Drizzle contra o estado resultante das migrações contidas em `drizzle/migrations/`, não contra o seu banco de dados
- Produz arquivos de migração SQL com carimbo de data/hora em `backend/drizzle/migrations/`
- Os arquivos podem ser revisados, editados e adicionados ao controle de versão
- Identifica todas
  as instruções na nova migração que impliquem em perda de dados, usando a mesma verificação que o `db push`
  executa antes de aplicar mudanças: tabelas, colunas, schemas, views ou tipos removidos, comandos
  `TRUNCATE`, mudanças de tipo que possam truncar valores, alterações em
  chaves primárias, ou a remoção de restrições CHECK ou EXCLUDE existentes no banco. O arquivo
  é gravado normalmente e o comando retorna código 0, atuando como alerta sem impedir o processo.
- Finaliza indicando
  os próximos passos: `cora db migrate` e, caso seja a primeira migração do projeto, a instrução
  `--baseline <version>` necessária para bancos que o boot já configurou previamente. Migrações
  posteriores não recebem a sugestão de baseline, pois aplicar baseline em migrações destrutivas
  pularia seus comandos `DROP`; execuções que não geram novas migrações apenas relatam esse fato.
- Escreve dois arquivos quando você acrescenta um rótulo a um enum e o usa na mesma mudança:
  `<version>_<name>_enum_labels.sql` e depois o resto. O PostgreSQL recusa um rótulo na
  transação que o acrescenta. Mantenha os dois, nessa ordem.

**Restrições CHECK adicionadas manualmente em migrações são removidas pela migração seguinte.** O comando `db generate`
compara seus arquivos de migração e não o banco de dados, e o Atlas não possui mecanismos para desconsiderar
elementos específicos dessa comparação. Desse modo, restrições CHECK ou EXCLUDE adicionadas
manualmente a uma migração — que não possam ser expressas no código das tabelas — serão marcadas como
`ALTER TABLE … DROP CONSTRAINT …` na migração subsequente, mescladas na
mesma instrução da alteração real. O relatório gerado avisa sobre a remoção caso o
banco já possua a restrição; contudo, ele não a retira do
arquivo. Exclua a instrução manualmente antes de executar `cora db migrate` ou utilize
`cora db migrate --refuse-destructive` para abortar a aplicação. O `db push`, por outro lado, consulta o
banco diretamente e preserva a restrição.

As migrações geradas são arquivos SQL puros — você pode inspecioná-las e ajustá-las antes da execução.
Depois de uma edição, atualize o checksum em `atlas.sum`. Sem isso, o `cora db migrate` para, diz que o arquivo foi alterado depois de gerado e imprime este comando. Execute-o somente se nenhum banco de dados tiver executado o arquivo ainda. Se algum já o fez, deixe o arquivo como estava e escreva a alteração como uma nova migração.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Executa todas as migrações pendentes:

```bash
cora db migrate
```

**O que ele faz:**
- Varre `drizzle/migrations/` em busca de migrações pendentes
- Aplica-as sequencialmente ao banco de dados
- Registra o histórico das migrações que já foram aplicadas
- Registra as
  políticas de RLS da mesma forma que o `db push` e a inicialização do servidor fazem,
  evitando que o primeiro boot após a migração recrie cada uma desnecessariamente.
  Como a migração foi construída a partir do estado das tabelas em sua respectiva época,
  a política só recebe a marcação se coincidir rigorosamente com a regra atual: o migrate a recria
  temporariamente a partir da regra sob outro nome, em uma transação revertida,
  e compara o que o Postgres armazenou, à semelhança do `db push --dry-run`. Políticas com
  divergências não recebem a marcação e o boot seguinte as reaplica em sua respectiva tabela
- Nomeia cada migração que não executou por ser mais antiga que a primeira que este banco de dados executou.
  Um arquivo assim nunca é executado aqui. Renomeie-o para que a versão dele fique por último, execute
  `atlas migrate hash` como acima e migre de novo

A flag `--refuse-destructive`
interrompe o processo em caso de risco. Ela executa uma simulação prévia das migrações pendentes. Se alguma
instrução destruir dados, de acordo com os mesmos critérios de `db push` e `db generate`,
o comando lista essas instruções e finaliza com código 1. Nenhuma alteração é aplicada, nem mesmo
os arquivos anteriores à instrução perigosa. Sem a flag, o `db migrate` adota o comportamento padrão e
aplica todos os arquivos pendentes:

```bash
cora db migrate --refuse-destructive
```

Uma migração que recria uma coluna de busca textual a remove antes de criá-la novamente, logo esta flag
recusará essa migração. Leia a listagem exibida e execute `cora db migrate`
sem a flag para aplicar a alteração se estiver de acordo.

### Criando uma baseline de um banco de dados que o Corabase já inicializou

A cada inicialização, o Corabase assegura o schema necessário, e o comando `cora db push` o aplica de forma direta. Portanto, qualquer banco de dados que já tenha executado um deles conterá de antemão as tabelas e tipos que a primeira migração criaria. Em bancos sob essa condição e sem histórico prévio de migrações, o `cora db migrate` não aplica nada: ele lista as tabelas existentes e exibe o comando a ser executado com uma versão já preenchida. É a anterior à primeira migração, depois da inicial, que remove, renomeia, muda um tipo ou grava linhas, porque um boot nunca faz isso, ou a mais recente, se nenhuma migração o fizer. Ele não grava a baseline por conta própria.

Não há problema algum com a migração — o banco apenas foi provisionado por outro mecanismo. Defina a baseline no ponto em que o banco já se encontra uma única vez; o mesmo comando aplicará as migrações seguintes, e execuções futuras do `cora db migrate` ocorrerão de forma padrão:

```bash
cora db migrate --baseline 20260906101530
```

A versão corresponde ao prefixo numérico do arquivo de migração representativo do estado atual do banco *neste momento*. Essa migração e todas as anteriores a ela serão registradas como aplicadas; apenas as posteriores serão executadas. O boot nunca remove, renomeia nem grava linhas, então uma migração que faça isso precisa ser executada: estabeleça a baseline na versão anterior a ela, a menos que este banco já tenha essa mudança, pelo `cora db push` ou porque foi configurado pela primeira vez depois dela. Em bancos nos quais nenhuma aplicação Corabase jamais foi inicializada, não é necessária baseline — basta executar o migrate diretamente.

A mesma situação pode surgir durante o fluxo rotineiro: ao editar uma tabela com o `cora dev` em execução, o boot adiciona a coluna antes que o `cora db generate` crie a migração correspondente; assim, o `cora db migrate` falhará informando `column … already exists (42701)`. Defina a baseline dessa migração da mesma maneira. A flag `--baseline` opera mesmo em bancos que já possuem histórico de migrações: ela marca todas as migrações até a versão especificada como aplicadas usando `atlas migrate set` e avisa isso, ou informa que não há nada a marcar caso o histórico já tenha alcançado tal versão. Versões inexistentes em `drizzle/migrations` provocam a recusa antes de qualquer execução, exibindo as opções válidas.

## Renomear uma coluna e manter os dados

O `cora db push` e o `cora db generate` comparam nomes. Para eles, uma coluna renomeada é uma coluna removida e
outra adicionada, e os valores vão embora com a antiga. Há três formas de mantê-los.

**Deixe o nome no banco de dados.** Dê à coluna a nova chave e mantenha o nome antigo no builder. Nada muda no
banco, então é seguro com servidores em execução:

```typescript
import { col, defineTable } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id: col.serial().primaryKey(),
        // `headline` in your code and the API, `title` in the database
        headline: col.text("title").notNull()
    },
    rls: "admin-only"
});
```

**Com o `cora db push`, renomeie primeiro no banco de dados,** e depois na tabela:

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Faça isso antes de salvar o arquivo da tabela, porque o `cora dev` adiciona a coluna nova assim que a lê. O push
seguinte reescreve os índices e as políticas da coluna e não remove dados. Se a coluna nova já existe, copie os
valores e deixe depois que o push remova a antiga:

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**Com migrações, edite o arquivo.** O `cora db generate` escreve isto, e avisa que destrói dados:

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Substitua essa instrução e deixe o resto do arquivo como está:

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

Se a instrução tiver outras cláusulas, mantenha-as em uma instrução à parte. Depois atualize o checksum,
[como acima](#cora-db-generate), e execute `cora db migrate` antes do deploy do novo servidor. Um servidor que
inicie antes adiciona a coluna nova, e a renomeação para então em `already exists`. Um índice da coluna antiga
fica até a sua próxima migração, que o remove.

A partir do momento em que a coluna é renomeada no banco, um servidor que ainda rode o código antigo falha nessa
tabela até o novo assumir. Escolha um horário tranquilo, ou a primeira forma.

## Fluxo de trabalho de produção

O fluxo seguro e passível de auditoria para ambientes de produção:

```bash
# 1. Edite uma tabela em backend/schema/
# 2. Gere o schema Drizzle
cora schema generate

# 3. Crie os arquivos de migração SQL
cora db generate

# 4. Revise o SQL gerado em backend/drizzle/migrations/
# 5. Adicione a migração ao controle de versão
git add backend/drizzle/migrations/

# 6. Aplique em produção
#    Bancos previamente inicializados pelo Corabase necessitam de baseline no primeiro uso —
#    veja "Criando uma baseline de um banco de dados que o Corabase já inicializou" acima.
cora db migrate
```

## Próximos passos

- **[Geração de schema](/docs/cli/schema)** — O schema do Drizzle, o `cora db push` e os comandos `cora schema`
- **[Comandos de banco de dados](/docs/cli/database)** — Backups, branches e a mudança de um banco de dados
