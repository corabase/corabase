---
sourceHash: 2636345e59ab90d3
title: Slots
sidebar_label: Slots
description: Referência para todos os slots do Corabase — os locais nomeados onde seu próprio componente é colocado, ao lado de uma parte integrada ou no lugar dela.
---

## Visão Geral

Slots são os locais nomeados onde você coloca seu próprio componente React: uma única forma, uma entrada `{ slot, Component }`, para todos os locais. O nome de cada slot tipa as props que seu componente recebe. O Corabase tem 46: 26 que adicionam algo a uma parte — a página inicial, navegação, visualizações de coleção, formulários de linha, a barra de aplicativos (app bar) e muito mais — e 20 [slots de parte](#slots-de-parte) que contêm uma parte integrada cada, onde seu componente a substitui ou envolve.

Todos os slots na tabela abaixo são renderizados. Se você registrar um componente para um slot e não vir nada, a falha está no seu componente ou em suas props, não no slot — `UNRENDERED_SLOTS` em `@corabase/cms-types` está vazio, e um teste obtém essa lista verificando os locais de renderização, de modo que um slot não pode ser declarado aqui sem um local de renderização.

## Uso

### Via prop do `<Corabase>`

```tsx no-verify
<Corabase
    client={client}
    slots={[
        {
            slot: "navigation.footer",
            Component: MyNavigationFooter,
            order: 10
        },
        {
            slot: "collection.actions",
            Component: BulkExportButton
        }
    ]}
>
```

### Via `customizeTable`, para uma tabela

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Um slot renderizado dentro de uma coleção (`collection.*`, `row.*`, `form.*`,
`field.*`, `kanban.*`) também recebe componentes dos `slots` de uma tabela, por cima
dos da aplicação:

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### Via plugin

```typescript
const myPlugin: CorabasePlugin = {
    key: "my-plugin",
    slots: [
        {
            slot: "home.cards",
            Component: AnalyticsCard,
            order: 20
        }
    ]
};
```

:::note
`order` controla a ordem de renderização — valores menores renderizam primeiro. O padrão é `50`.
:::

## Slots Disponíveis

#### Página Inicial

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Ações no cabeçalho da página inicial |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Cards adicionais na página inicial |
| `home.children.start` | `PluginGenericProps` | Conteúdo no início da página inicial |
| `home.children.end` | `PluginGenericProps` | Conteúdo no final da página inicial |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Widget compacto dentro de um card de coleção da página inicial |
| `home.collection.actions` | `PluginHomePageActionsProps` | Ações nos cards de coleção da página inicial |

#### Navegação

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Abaixo do logotipo na barra lateral (drawer) |
| `navigation.footer` | `NavigationSlotProps` | Acima do botão de recolher na parte inferior da barra lateral |

#### Visualização de Coleção

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | Ações da barra de ferramentas no lado final (após as `Actions` da coleção) |
| `collection.actions.start` | `CollectionActionsProps` | Ações da barra de ferramentas no lado inicial (ao lado dos filtros) |
| `collection.header.action` | `CollectionHeaderActionProps` | Botões de ação no cabeçalho da coluna |
| `collection.add-column` | `CollectionAddColumnProps` | Área "Adicionar coluna" no cabeçalho da tabela |
| `collection.error` | `CollectionErrorProps` | Exibição do estado de erro para uma coleção |
| `collection.toolbar` | `CollectionToolbarProps` | Widgets extras dentro da linha da barra de ferramentas da coleção |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widgets acima da tabela da coleção |

Onde um slot de coleção recebe o `tableController` ou `selectionController` da
visualização, eles lidam com as linhas conforme o servidor as envia:
`tableController.rows` (com seus ids nas mesmas posições em
`tableController.ids`, `loading`, `error` e o filtro, busca e ordenação da
barra de ferramentas), e uma seleção por id — `selection` é
`{ type: "rows", ids, rows }` ou `{ type: "query", query, excludedIds, count }`,
e `isSelected(id)` consulta uma linha específica.

#### Entidade / Formulário

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Ações na barra de ações do formulário de entidade. Recebe o `id` do registro (ausente enquanto for novo), `path`, `status`, `collection` e `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Ações acima da barra de ações do formulário |
| `form.before` | `PluginFormActionProps` | Conteúdo antes do título/lista de campos do formulário |
| `form.after` | `PluginFormActionProps` | Conteúdo após a lista de campos do formulário |
| `row.actions` | `RowActionsSlotProps` | Ações por linha em tabelas de coleção, ao lado das ferramentas de linha integradas. Recebe a linha como o servidor a envia (`row`), seu `id`, `path`, `collection`, o `selectionController` da tabela e o `context` |
| `field.before` | `RowFieldSlotProps` | UI injetada antes de um campo de formulário individual. Recebe o `propertyKey` e o `property` do campo, e o `path` e o `id` do registro (ausente enquanto for novo) |
| `field.after` | `RowFieldSlotProps` | UI injetada após um campo de formulário individual |

#### Global / Shell

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Busca entre coleções (cross-collection), na barra de aplicativos ao lado das breadcrumbs |
| `shell.toolbar` | `ShellToolbarProps` | Ações de nível superior, no final da barra de aplicativos |

:::note
Para um widget na página inicial, use `home.children.start`, `home.children.end`,
`home.cards` ou `home.card.widget` — essas são as quatro posições da página inicial.
Não existe `dashboard.widget`: ele recebia apenas o contexto, portanto, não nomeava
nenhuma posição em uma página que já tinha quatro.

Para uma UI de filtro ao lado de uma tabela, use `collection.toolbar` ou
`collection.widgets`. Não existe `collection.filter-panel`: o painel de administração não possui
uma barra lateral de filtros onde ele possa ser renderizado.
:::

#### Kanban

| Slot | Tipo de Props | Descrição |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | UI de configuração do quadro kanban |
| `kanban.add-column` | `KanbanAddColumnProps` | "Adicionar coluna" na visualização kanban |

## Slots de Parte

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Um slot de parte contém uma parte integrada. Cada contribuição para ele recebe as
props da parte e, como `OriginalComponent`, aquilo que ela substitui: renderize-o para
manter a parte dentro da sua, omita-o para substituir a parte. As contribuições
se encadeiam por `order`, primeiro as da aplicação e, por cima, as de uma tabela. O que cada uma recebe é
`SlotComponentProps<"row.form">`, abaixo. Consulte
[Substituindo Partes Integradas](/docs/frontend/component-overrides).

| Slot | A parte |
|------|----------|
| `shell.app-bar` | A barra de cabeçalho na parte superior da página |
| `shell.drawer` | A barra lateral (drawer) de navegação |
| `navigation.item` | Um link na barra lateral |
| `navigation.group` | Um cabeçalho de grupo na barra lateral |
| `home.page` | A página inicial no modo de conteúdo |
| `home.collection-card` | O card de uma coleção na página inicial |
| `studio.home` | A página inicial do Studio |
| `auth.login` | A tela de login |
| `collection.view` | A página completa da coleção |
| `collection.table` | A visualização em formato de planilha |
| `collection.card` | Um card da visualização em cards |
| `collection.empty-state` | O que uma coleção exibe quando não tem linhas, ou nenhuma corresponde |
| `collection.action-bar` | Os botões da barra de ferramentas |
| `collection.filter-field` | O campo de filtro de uma coluna |
| `row.form` | O formulário de uma linha |
| `form.action-bar` | A barra de salvar e cancelar do formulário |
| `row.detail` | A visualização somente leitura de uma linha |
| `row.side-panel` | O painel lateral em que uma linha é aberta |
| `row.preview` | O chip de pré-visualização de uma referência |
| `row.missing-reference` | O que uma referência a uma linha ausente exibe |

## Referência de Props dos Slots

O que um slot entrega ao seu componente é `SlotComponentProps<"name">`, exportado
de `@corabase/cms`: as props do slot e, para um slot de parte, `OriginalComponent`.
Os tipos de props também são exportados com seus próprios nomes:

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Cada tipo de props fornece acesso ao contexto relevante para a localização do slot — metadados da coleção, dados da entidade, estado de navegação e muito mais. Consulte as definições de tipo individuais para obter detalhes completos das propriedades.

## Relacionados

- [Substituindo Partes Integradas](/docs/frontend/component-overrides/) — os slots de parte, em profundidade
- [Extending Corabase](/docs/frontend/extending/) — o restante da superfície de extensão
- [Plugins](/docs/plugins/) — distribuindo conteúdo de slot como um plugin
