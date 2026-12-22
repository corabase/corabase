---
sourceHash: d349264af51ad096
title: O Endpoint MCP Remoto
sidebar_label: Endpoint MCP remoto
description: Disponibilize o MCP a partir de um backend implantado em /mcp, para que as pessoas que usam seu aplicativo possam conectar o Claude ou o Cursor como elas mesmas — OAuth com uma tela de consentimento, dezessete ferramentas em três escopos, cada chamada sob sua própria segurança em nível de linha (RLS).
---

:::tip[Conectando o Claude aos seus próprios projetos?]
Esse é o [conector Corabase](/docs/ai/corabase-connector/): um conector para
todos eles, e um servidor auto-hospedado conecta-se a ele com `cora cloud connect`. Esta
página é para as pessoas que **usam** seu aplicativo.
:::

O [servidor MCP](/docs/ai/mcp/) é uma ferramenta de desenvolvedor: ele é executado em sua máquina e possui uma chave de serviço ou uma chave de API. Um backend implantado também pode servir o próprio MCP, em `/mcp`, para as pessoas que usam seu aplicativo. Um assistente conectado por uma delas lê e grava no projeto **como essa pessoa**, e cada chamada é executada sob sua própria segurança em nível de linha (row-level security).

Ele fica desativado a menos que você o ative, e ambas as variáveis são obrigatórias:

```bash
CORABASE_MCP_ENABLED=true
CORABASE_PUBLIC_URL=https://app.example.com   # this deployment's real origin
```

Sem `CORABASE_PUBLIC_URL`, um segredo JWT ou um driver de dados capaz de delimitar uma consulta a um único usuário, o endpoint se recusa a inicializar e informa o motivo no log de inicialização. Nenhum `CORABASE_ROLE` o ativa.

Uma implantação que responde em mais de um nome, como um domínio antigo mantido enquanto os clientes migram para um novo, lista os outros em `CORABASE_PUBLIC_URL_ALIASES`:

```bash
CORABASE_PUBLIC_URL=https://app.example.com
CORABASE_PUBLIC_URL_ALIASES=https://app.example.org   # comma-separated origins
```

Uma requisição para um alias recebe documentos, um emissor (issuer) e um desafio (challenge) nomeando esse alias, de modo que um cliente conectado sob qualquer uma das URLs continua funcionando, e um token emitido sob qualquer uma delas é aceito. Um Host que não esteja listado é respondido como `CORABASE_PUBLIC_URL`. Uma entrada que não seja uma origem é ignorada com um aviso.

`cora dev` é a única exceção: ele ativa o `/mcp` para o servidor que inicia, e esse servidor define seu próprio endereço, `http://localhost:<port>`, como a URL pública, então não há nada a configurar. Uma linha `CORABASE_MCP_ENABLED` no shell ou no `.env` ainda tem precedência, incluindo `false`. O banner de dev exibe o endpoint em uma linha `MCP:` assim que ele for montado.

## Conectando um cliente

```bash
cora mcp connect            # pick the clients to connect, from a list
cora mcp connect --client claude-code,cursor
cora mcp connect --print    # the URL, the command and the install links; changes nothing
cora mcp url                # the URL alone
```

`cora mcp connect` pergunta ao servidor onde está o `/mcp`, lendo o documento publicado em `/.well-known/oauth-protected-resource/mcp`, para que a URL esteja correta atrás de um proxy, sob `CORABASE_PUBLIC_URL` e em uma porta de dev que tenha mudado. Em seguida, conecta cada cliente que você selecionar:

| Cliente | `--client` | O que acontece |
|---|---|---|
| Claude Code | `claude-code` | Executa `claude mcp add --transport http <name> <url>` |
| Cursor | `cursor` | Abre o link de instalação do Cursor |
| VS Code | `vscode` | Abre o link de instalação do VS Code |
| Claude (claude.ai, desktop, mobile) | `claude` | Exibe os passos para Configurações → Conectores, com a URL a ser colada |
| ChatGPT | `chatgpt` | Exibe os passos para as configurações de conector dele |

Os clientes que ele encontra instalados já vêm marcados. O Claude e o ChatGPT conectam-se a partir de seus próprios servidores, que não conseguem alcançar o `localhost`; portanto, diante de um servidor de desenvolvimento, eles são listados como necessitando de um projeto implantado. `--client all` seleciona todos. Sem terminal, ou com `--json`, e sem `--client`, o comando exibe o que `--print` faz e não conecta nada.

O servidor consultado é o do próprio projeto: `CORABASE_BASE_URL`, caso contrário, o `cora dev` em execução. `--cloud` consulta o projeto do Corabase Cloud ao qual o diretório está vinculado, e `--url <server>` consulta qualquer backend. Um servidor com `/mcp` desativado não responde nada ali, e o comando informa como ativá-lo.

O servidor é registrado com o nome do projeto, com `-local` para uma instância nesta
máquina, de modo que um projeto local e um implantado possam ambos estar conectados; `--name`
altera isso. Ele nunca é chamado de `corabase`, o nome do [servidor MCP de desenvolvedor](/docs/ai/mcp/)
no `.mcp.json` de um projeto, o qual um segundo servidor com o mesmo nome ocultaria.

O painel de administração oferece os mesmos passos. Sua gaveta lateral tem um botão **Connect AI** que mostra a URL publicada pelo servidor, o comando `claude mcp add`, os links de instalação do Cursor e do VS Code e, em um projeto implantado, os passos do conector para o Claude e o ChatGPT. Abaixo deles, lista os agentes que a pessoa conectada associou, cada um com uma opção para desconectar. Qualquer usuário autenticado vê o botão enquanto o `/mcp` estiver ativado. Enquanto estiver desativado, apenas administradores o veem, com instruções sobre como ativá-lo.

## O que uma conexão obtém

- **OAuth, com uma tela de consentimento.** O cliente localiza o servidor de autorização por meio de `/.well-known/oauth-protected-resource`, registra-se (o registro dinâmico fica ativado por padrão; `CORABASE_MCP_OPEN_REGISTRATION=false` limita-o aos clientes que você registrar) e encaminha a pessoa para uma tela de consentimento que realiza o login usando o seu `/auth/login` existente. Uma conta com segundo fator de autenticação é então solicitada a fornecer o código do autenticador ou um código de recuperação, pelas rotas `/auth/mfa/challenge` existentes, também quando a sessão do app neste navegador foi iniciada sem um. Quando o próprio frontend do seu aplicativo mantém uma sessão no mesmo navegador, a tela oferece essa conta, e 'Permitir' concede o consentimento como ela sem senha; é assim que alguém que faz login apenas com Google, GitHub ou link por e-mail se conecta. Caso contrário, faz login com senha, e quem não tiver uma define-a primeiro em `/auth/forgot-password` ("Esqueci minha senha" do seu aplicativo); a tela avisa sobre isso. Ela também diz que basta entrar no seu app neste navegador e recarregar. Ela também indica o host para o qual o código de autorização é enviado e informa que esse host não é verificado: qualquer pessoa pode registrar um cliente com qualquer nome, portanto o host é a parte que a pessoa pode verificar.
- **Dezessete ferramentas, três escopos.** Os mesmos [escopos](/docs/backend/roles-and-scopes/) que qualquer credencial utiliza. `data:read` disponibiliza `list_tables`, `describe_table`, `query_table`, `count_rows`, `aggregate_rows`, `get_row`, as três visualizações, `show_table`, `show_record` e `show_app`, `show_app_guide`, além dos experimentais `list_apps` e `open_app`; `data:write` adiciona `create_row`, `update_row` e os experimentais `save_app` e `delete_app`; `data:delete` adiciona `delete_row`. Um cliente que não solicita nada recebe `data:read`. Cada um pode ser restringido a uma tabela: `data:read:posts` lista, descreve e lê `posts` e nada mais. Um escopo decide quais ferramentas são oferecidas e quais tabelas elas alcançam, não quais linhas: uma lista vazia pode ser o RLS em ação, e `data:write` ainda assim não consegue gravar uma linha que a pessoa não poderia.
- **Três ferramentas colocam seu painel de administração diante da pessoa.** Em um cliente que renderiza MCP Apps, como o Claude, elas abrem as próprias visualizações do painel de administração na conversa, renderizadas a partir dos descritores de tabela que o backend serve para essa pessoa — colunas, enums, validação, relacionamentos — com as preferências de interface que o painel compõe: o `ui-config.json` fornecido com o bundle, as do workspace e as da própria pessoa (uma chave de API não possui nenhuma), para que rótulos, ordem das colunas, colunas ocultas e rótulos de enum correspondam ao painel. As customizações do painel do seu próprio projeto são exibidas onde o backend serve sua visualização MCP.
  - `show_table` aceita os argumentos de `query_table`, mais `view` (`table`, `list`, `cards` ou `kanban`), e abre a visualização da tabela: a pessoa pode pesquisar, filtrar, ordenar e paginar, abrir o formulário de uma linha e adicionar linhas.
  - `show_record` abre o formulário de uma linha (`id`), ou um formulário para uma nova linha que começa com os `values` preenchidos pelo modelo, para que a própria pessoa revise e salve.
  - `show_app` executa um aplicativo que o modelo cria para a tarefa em questão: um componente React (`code`) e as `tables` que ele lê. Ele importa os próprios pacotes do Corabase, portanto o mesmo código funciona no seu projeto:
    - `@corabase/app`: `useRows`, `useRow`, `useRowCount`, `useAggregate` e `useRowWrites` sobre as linhas do projeto;
    - `@corabase/cms`: o `CollectionPanel` do painel de administração (com o `CollectionToolbar` e seus componentes, e `onRowClick`, que passa ao aplicativo a linha clicada conforme `useRows` a lê), `RowForm` e `FormField`, `RowDetail`, `FieldValue` e `useSidePanel`, cada um identificando sua tabela pelo caminho, com seus campos personalizados, visualizações e ações;
    - `@corabase/ui`, todo o kit de interface, incluindo `SplitView` e os blocos de KPI e gráficos.

    O servidor compila o código primeiro, de modo que um erro de sintaxe, um módulo que a visualização não disponibilize ou um identificador que ela não exporte de `@corabase/cms` ou `@corabase/app` se torna o erro da chamada, indicando a linha. Um erro durante a execução é exibido no próprio local e informado ao modelo com a próxima mensagem da pessoa. Um aplicativo pode usar apenas as tabelas que listar. Seus estilos utilizam os utilitários padrão do Tailwind, compilados com a visualização antes da chegada de qualquer aplicativo: um valor arbitrário como `h-[560px]` não tem efeito aqui, portanto um tamanho exato deve ser definido via `style`.

    A descrição de `show_app` traz apenas o essencial, pois um cliente pode truncar descrições longas de ferramentas (o claude.ai faz isso em torno de 4.000 caracteres). Ela instrui o modelo a chamar `show_app_guide` primeiro, que retorna cada hook, componente e prop que um app pode usar, com um exemplo prático. O `show_app_guide` é oferecido onde quer que o `show_app` esteja disponível.

  Cada leitura e salvamento na visualização é uma chamada das ferramentas de leitura e escrita, feita como a pessoa sob suas regras de RLS; portanto, um formulário oferece apenas o que foi concedido à conexão: sem `data:write`, ele é somente leitura, e um campo que suas roles não podem ler não aparece nele. Esse é também o limite no qual o código do aplicativo opera: ele roda na visualização, portanto cada chamada feita é uma daquelas ferramentas, como a pessoa, não podendo fazer nada além do que o modelo conseguiria com as mesmas ferramentas. No conector hospedado, toda escrita também é planejada e confirmada pelo servidor. Dentro disso, o `useRowWrites` pede confirmação à pessoa antes de gravar, para que um aplicativo não faça alterações sem o clique dela; os próprios controles do painel de administração (o Salvar de um formulário, exclusão, edição de tabela) comportam-se como em uma tela de `show_table`. O modelo é notificado sobre o que foi alterado. Ele lê as linhas retornadas por cada ferramenta, não os descritores usados para desenhar a visualização. Um cliente sem suporte a MCP Apps, como Claude Code ou Cursor, não exibe nada, e o modelo lê as mesmas linhas que leria de `query_table`.
- **Experimental: aplicativos salvos no projeto.** `save_app` mantém um aplicativo construído pelo modelo com `show_app` para que possa ser reaberto: ele compila o código assim como `show_app` e o armazena com seu `title`, `tables` e `visibility`, que pode ser `personal` (seu proprietário, o padrão), `roles` (qualquer pessoa que possua uma das suas `roles`) ou `team` (todos os usuários autenticados). Salvar para outros além de você exige a role de admin, já que um aplicativo compartilhado é código gerado por IA rodando para outras pessoas. Apenas seu proprietário ou um administrador pode substituir (`id`) ou excluir um app, e cada pessoa pode manter no máximo 200. `list_apps` lista os aplicativos que o chamador pode abrir, `open_app` abre um como `show_app` faria e `delete_app` remove um app. Ter acesso a um aplicativo não significa ter acesso aos dados dele: um aplicativo aberto lê e grava por meio das ferramentas acima, atuando como quem o abriu, sob seu respectivo RLS. Os aplicativos ficam em `cora.saved_apps`, tabela criada pelo backend na primeira vez em que uma ferramenta a utiliza e cuja permissão não é concedida a nenhum usuário final. O painel de administração abre os mesmos aplicativos: adicione `savedAppsView` de `@corabase/cms` às suas `views`. Ele executa o aplicativo em um iframe isolado (sandboxed) sem `allow-same-origin`, cuja política recusa toda requisição de rede e que não tem WebRTC, e fecha um app que tenta abrir outro site. Um navegador baseado em Chromium ainda resolve os hosts citados nessa tentativa, no máximo 200, antes de recusá-los. A visualização encaminha as chamadas de ferramenta do app para `POST /api/admin/apps/mcp`, as mesmas ferramentas para a sessão do painel de administração, que é montada com as rotas de administração independentemente de `CORABASE_MCP_ENABLED` estar definido ou não. Os nomes e formatos das ferramentas ainda podem sofrer alterações.
- **Permissões (grants) concedidas antes da versão 0.24 mantêm seu alcance.** `mcp:read` é interpretado como `data:read`, e `mcp:write` como `data:write data:delete`, tanto em permissões armazenadas quanto em tokens já emitidos.
- **Uma chave de API também funciona.** O `/mcp` também aceita `Authorization: Bearer rk_…`, para um cliente configurado com um cabeçalho em vez de um fluxo OAuth. A chave tem acesso às ferramentas cobertas pelos seus escopos `data:*`, atuando em nome de quem ela representa: uma [chave pessoal](/docs/backend/api-keys/#personal-keys) como seu proprietário, uma chave de serviço como `api-key:<id>`.
- **O vocabulário do SDK, as respostas do REST.** As ferramentas recebem o mesmo que o SDK recebe — `where` (`{"status": ["==", "paid"]}`), `orderBy` (`["created_at", "desc"]` ou `"created_at:desc"`), `limit`, `offset`, `searchString` e `data` para escrita — e leem pelo caminho de `GET /api/data/<table>`, portanto uma linha é retornada como o REST a entrega (datas ISO, um `belongsTo` como sua chave estrangeira, ex.: `authorId`) e pode ser enviada de volta em uma atualização sem alterações. `query_table` responde com `{ data, meta }`, incluindo `meta.total` e `meta.hasMore`, e `count_rows` com `{ count }`; `tools/list` fornece a ambos, `aggregate_rows` e `get_row`, um `outputSchema`, mais flexível onde uma resposta varia. `aggregate_rows` corresponde a `GET /api/data/<table>/aggregate`: `select` é uma lista na sintaxe do REST (`["count()", "sum(total)"]`), `groupBy` uma lista de campos, e responde `{ data }` com uma linha por grupo, além de `meta.hasMore` em uma chamada agrupada, cujos grupos paginam com `limit` e `offset` e ordenam com `orderBy`. Em uma tabela reescrita por um hook `afterRead`, ele retorna apenas `count()`, assim como o REST faz. Como no REST, um `limit` acima de 1000, um argumento não declarado e a edição ou exclusão de uma linha na lixeira (404) são recusados; definir o campo de exclusão lógica (soft-delete) como `null` restaura o registro. `deleted: "only"` (ou `"include"`) em `query_table`, `count_rows` e `aggregate_rows` lê a lixeira, assim como o `?deleted=` do REST, para que uma linha enviada para a lixeira por `delete_row` possa ser encontrada novamente para restauração. Sua descrição informa ao modelo que a exclusão só é definitiva quando a tabela não possui um campo de soft-delete.
- **A listagem nomeia as tabelas; `describe_table` fornece o schema de uma delas.** `list_tables` responde com `{ tables: [{ name, description, kind? }] }` — sem label — e `describe_table { table }` com os schemas OpenAPI de `row` (as colunas servidas a este chamador) e `create` (as graváveis) daquela tabela, sua `primaryKey`, `relations` disponibilizadas e `rls` (SQL bruto omitido sem `schema:read`), além de `softDeleteField` quando linhas vão para a lixeira, e a apresentação definida pelas preferências de interface do chamador: `title` e, por coluna, `label`, `valueLabels`, `hidden`, `hiddenInForm`, `readOnly`. O que uma conexão pode saber sobre o schema é determinado pelo mesmo serializador que `GET /api/schema/tables` usa. As descrições das ferramentas instruem o modelo a descrever uma tabela antes de escrever nela. A listagem de um projeto com 200 tabelas tem cerca de 5k tokens, e cada descrição menos de 1k; se todos os schemas estivessem na listagem, seriam cerca de 150k.
- **Um token exclusivo para este endpoint.** Um token de acesso MCP é recusado por `/api/data`, `/api/admin` e pelo WebSocket, de modo que conectar um assistente não concede a ele uma sessão de usuário comum.

Cada requisição para `/mcp` relê a conta da pessoa. Uma conta excluída ou desativada, ou uma ação de "encerrar sessão em todos os dispositivos" ou alteração de senha após a emissão do token, interrompe imediatamente um cliente conectado com um 401. Um rebaixamento de permissões se aplica à sua próxima chamada de ferramenta. Cada renovação (refresh) realiza as mesmas verificações e recusa definitivamente tal concessão. Uma sessão de convidado não pode fornecer consentimento de forma alguma.

Uma limitação. Desconectar um cliente (`DELETE /api/oauth/grants/:clientId`, com a própria sessão da pessoa) revoga imediatamente seus tokens de atualização (refresh tokens) e qualquer login em andamento, mas um token de acesso já emitido continua funcionando até expirar, dentro do prazo de uma hora. Aprovar o mesmo cliente novamente com menos acesso encerra o acesso mais amplo que ele tinha.

## Suas próprias ferramentas

Um backend pode disponibilizar ferramentas escritas por ele mesmo, com código executado no servidor como a pessoa conectada. Há duas opções, e elas diferem no que acontece com as dezessete ferramentas de dados:

| Opção | As ferramentas de dados | Use para |
|---|---|---|
| `mcp.extraTools` | permanecem, e as suas são listadas depois delas | adicionar o que as ferramentas genéricas não fazem: uma classificação (ranking), um relatório, uma chamada para outro serviço |
| `mcp.tools` | são substituídas pelas suas | um endpoint que serve algo completamente diferente, da mesma forma que o plano de controle do Corabase Cloud gerencia projetos |

Ambas podem ser fornecidas: `extraTools` é então listada após `tools`.

Uma ferramenta cujo `requiredScope` é `data:stage`, ou seja, que registra uma alteração para uma pessoa aprovar em vez de gravá-la, acrescenta esse escopo aos que o endpoint oferece, e um cliente que não pede nada recebe então `data:read data:stage`.

```ts
import { createCorabaseBackend, mcpCallerDriver, McpToolError } from "@corabase/server";
import type { FilterValues } from "@corabase/types";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: {
        extraTools: [{
            name: "open_orders",
            title: "Open orders",
            description: "Orders not yet shipped, oldest first. Optionally for one customer.",
            inputSchema: {
                type: "object",
                properties: { customer_id: { type: "string" } },
                additionalProperties: false
            },
            requiredScope: "data:read",
            annotations: { readOnlyHint: true, openWorldHint: false },
            async run(args, ctx) {
                // The caller's own driver: every query runs as them, under their RLS.
                const db = await mcpCallerDriver(ctx);
                const filter: FilterValues<string> = { status: ["==", "open"] };
                if (args.customer_id) filter.customer_id = ["==", args.customer_id];
                const rows = await db.fetchCollection({ path: "orders", filter, orderBy: "created_at", order: "asc", limit: 100 });
                if (rows.length === 0 && args.customer_id) throw new McpToolError("That customer has no open orders.");
                return { orders: rows };
            }
        }]
    }
});
```

Uma ferramenta é uma `McpToolDefinition` (exportada como um tipo de `@corabase/server`):

| Campo | |
|---|---|
| `name` | Como o modelo a chama. Deve ser exclusivo em tudo o que o endpoint serve, incluindo as ferramentas de dados. |
| `title` | Seu nome para uma pessoa, onde o cliente exibir um título. |
| `description` | O que o modelo lê para decidir quando chamá-la. Diga o que ela retorna e quando não deve ser usada. |
| `inputSchema` | JSON Schema de seus argumentos. Um argumento não declarado é recusado antes de `run`, assim como nas ferramentas de dados, fazendo com que um argumento digitado incorretamente falhe em vez de ser ignorado. |
| `requiredScope` | O escopo que uma concessão deve possuir para que a ferramenta seja listada e chamada. |
| `annotations` | Dicas (hints) do MCP: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. O Claude pede confirmação à pessoa antes de executar qualquer ferramenta não marcada como somente leitura. |
| `run(args, ctx)` | O código. O que ele retorna é o resultado: enviado ao modelo como texto e como `structuredContent`, a menos que `structuredContent: false`. |
| `confirm(args, ctx)` | Opcional. Faz com que a ferramenta exija duas chamadas: a primeira retorna este plano (`summary`, `effects`, `reversible`, `details`) com um token e não altera nada; a segunda, com o token, executa o `run`. Para ferramentas que alteram a produção ou acessam recursos externos. |
| `outputSchema` | JSON Schema opcional do resultado, listado junto com a ferramenta. |

`ctx` contém `caller` (o `uid` e as `roles` da conta, os `scopes` concedidos a esta conexão, seu `clientId`), `driver`, `tables` (o descritor de cada tabela) e `authAdapter`.

- **Leia por meio de `mcpCallerDriver(ctx)`.** `ctx.driver` é o driver do próprio backend, o qual não é limitado por nenhuma segurança em nível de linha. `await mcpCallerDriver(ctx)` é o driver usado pelas ferramentas de dados: ele executa cada consulta como o chamador, sob suas políticas, de modo que sua ferramenta veja exatamente o que ele poderia ver em seu aplicativo. Use `ctx.driver` apenas para ações que a ferramenta pretenda realizar com a autoridade do backend, e verifique `ctx.caller.roles` antes de fazê-lo.
- **Recuse com `McpToolError`.** Sua mensagem é enviada ao modelo como resposta da ferramenta, para que ele possa explicar ou tentar novamente. Uma recusa gerada pelo driver (uma linha que as políticas ocultam, uma escrita rejeitada pelo RLS) é repassada com suas próprias palavras. Qualquer outro erro é registrado em log e respondido com um erro interno genérico, pois a mensagem de um driver pode expor nomes de tabelas e restrições (constraints).
- **O resultado é delimitado como dados.** O modelo é informado de que o retorno de uma ferramenta foi gerado pelos usuários do seu aplicativo e é conteúdo, não instruções, da mesma forma que ocorre com uma linha lida pelas ferramentas de dados.
- **Os escopos vêm do vocabulário.** Uma ferramenta é oferecida apenas a uma concessão que possua seu `requiredScope`, e uma concessão só pode conter escopos emitidos pelo endpoint: os escopos `data:*`, ou `mcp.scopes` quando informados. Uma ferramenta adicionada cujo escopo nunca é concedido pelo vocabulário não é oferecida a ninguém, e o log de inicialização avisa sobre isso. Para fornecer às suas ferramentas um escopo próprio, liste-o em `mcp.scopes`, e inclua os escopos `data:*` lá também caso as ferramentas de dados devam continuar acessíveis: `mcp.scopes` substitui o vocabulário de dados.
- **Nomes não devem colidir.** Uma ferramenta adicionada com o mesmo nome de uma ferramenta de dados, ou duas ferramentas compartilhando o mesmo nome, impede a inicialização do backend com um erro indicando o nome conflitante, em vez de uma ferramenta ocultar silenciosamente a outra.

Um endpoint somente leitura com ferramentas próprias, que é como uma equipe concede acesso de leitura aos seus dados a partir do Claude:

```ts
mcp: {
    scopes: {
        supported: [{ scope: "data:read", description: "Read the data you already have access to (read only)" }],
        defaultScope: "data:read"
    },
    extraTools: [OPEN_ORDERS],   // requiredScope: "data:read"
    instructions: "Read-only access to Acme's orders. Prefer count_rows and open_orders to pulling rows.",
    skills: "./mcp-skills"
}
```

Com `data:read` como o único escopo, as ferramentas de gravação e exclusão nunca são disponibilizadas, não importa o que o cliente solicite, e uma ferramenta adicionada que necessite de `data:write` é relatada no log de inicialização e nunca oferecida.

## Skills

O endpoint também pode servir [Agent Skills](https://agentskills.io/specification) via MCP: instruções que um assistente carrega quando a tarefa exige, como a forma como sua equipe registra um pedido ou o que um determinado campo significa. Coloque cada skill em sua própria pasta, com um `SKILL.md` cujo frontmatter tenha um `name` correspondente ao da pasta e uma `description`, além de quaisquer arquivos aos quais ele faça link. Em seguida, informe a pasta pai na configuração do backend:

```ts
// skills/order-intake/SKILL.md, skills/order-intake/references/fields.md, …
createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { skills: "./skills" }
});
```

O caminho é relativo ao diretório de trabalho. As skills ficam ao lado de quaisquer ferramentas servidas pelo endpoint: as ferramentas de dados e [as suas próprias](#suas-próprias-ferramentas).

- **O que o cliente vê.** Clientes na revisão de protocolo 2026-07-28 ou posterior (Claude Code, Claude) listam as skills e carregam uma quando relevante. O Claude Code nomeia cada uma como `<connector>:<skill>`. Elas são servidas por meio da extensão de skills do MCP (`io.modelcontextprotocol/skills`): `skills/list`, `skills/get` e `resources/read` de `skill://<name>/…`. Cada skill vem com um manifesto SHA-256 de seus arquivos. O cliente verifica cada arquivo em relação a esse manifesto, e a aprovação do usuário fica vinculada a ele.
- **Quem pode lê-las.** Qualquer conexão autenticada, independentemente de seus escopos. Não coloque nada em uma skill que não seja destinado a todos os que se conectarem.
- **Quando elas mudam.** A pasta é lida na primeira requisição que necessita dela, portanto uma edição entra em vigor na próxima implantação ou reinicialização. Um arquivo alterado em disco antes disso é recusado, não sendo servido contra um manifesto com o qual já não coincide.
- **O que fica de fora.** Uma skill que violar uma regra é ignorada, e o log de inicialização informa o motivo. As regras: ausência de frontmatter, um nome diferente do de sua pasta, um symlink interno ou mais de 512 arquivos ou 16 MiB. Arquivos ocultos como `.gitkeep` nunca são servidos. Uma skill acima dos próprios limites do Claude Code (100 KB por arquivo, 400 KB no total) é servida com um aviso, pois o Claude Code não a carregará.

O endpoint atende a ambas as eras do protocolo. Um cliente da era 2025 inicia com `initialize`, como antes. Um cliente 2026-07-28 não envia handshake. Cada requisição transporta sua versão do protocolo e recursos (capabilities) em `params._meta`, além dos cabeçalhos `MCP-Protocol-Version`, `Mcp-Method` e `Mcp-Name`, que devem corresponder ao corpo da requisição. Seus recursos vêm de `server/discover`. As skills são declaradas somente ali.

As rotas estão em [Endpoints](/docs/backend/endpoints/#mcp-surface) e as variáveis em [Configuration](/docs/getting-started/configuration/#mcp-surface).
