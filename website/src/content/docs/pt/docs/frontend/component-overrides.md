---
sourceHash: c09751b598f728a2
title: Substituindo Partes Integradas
sidebar_label: Substituindo Partes Integradas
description: Coloque seu próprio componente em um slot de parte para substituir ou envolver uma parte integrada do admin, para toda a aplicação ou para uma tabela.
---

## Visão Geral

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Cada parte que o admin renderiza por conta própria — a barra de aplicativos, o drawer, a página inicial, a tela de login, a tabela de uma coleção, o formulário de uma linha — fica em um **slot de parte**. Você coloca um componente nele da mesma forma que em qualquer outro [slot](/docs/frontend/slots/): uma entrada `{ slot, Component }` em uma lista `slots`. O nome do slot tipa o que seu componente recebe.

Um componente em um slot de parte ocupa o lugar da parte. Ele recebe as props da parte e, como `OriginalComponent`, aquilo que ele substitui:

- **Omita `OriginalComponent`** e seu componente substitui a parte.
- **Renderize `OriginalComponent`** e seu componente a envolve: a parte integrada, com seu próprio layout ou lógica ao redor.

Para alterar apenas a *aparência* do admin — cores, fontes, cantos, logotipo — você não precisa de um componente: consulte [Theming & Branding](/docs/frontend/theming).

Um slot de parte recebe componentes de toda a aplicação (`<Corabase slots>`, ou os `slots` de um plugin) e, para as partes renderizadas dentro de uma coleção, de uma única tabela (`slots` em seu `customizeTable`).

---

## Para toda a aplicação

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Passe as entradas para o provedor raiz `<Corabase>`, junto com quaisquer outros slots.

```tsx
import { Corabase } from "@corabase/app";
import type { AnySlotContribution, SlotComponentProps } from "@corabase/cms";
import { MyAppBar } from "./components/MyAppBar";

// Wraps the login screen: the built-in form, with a header above it.
function BrandedLogin({ OriginalComponent, ...props }: SlotComponentProps<"auth.login">) {
    return (
        <div className="login-branding-container">
            <header className="branding-header">My Custom Brand</header>
            <OriginalComponent {...props} />
        </div>
    );
}

const slots: AnySlotContribution[] = [
    // Replaces the app bar: `MyAppBar` never renders `OriginalComponent`.
    { slot: "shell.app-bar", Component: MyAppBar },
    { slot: "auth.login", Component: BrandedLogin }
];

function App() {
    return (
        <Corabase client={corabaseClient} slots={slots}>
            {/* your app */}
            …
        </Corabase>
    );
}
```

---

## Para uma tabela

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Para alterar uma parte em apenas uma tabela, coloque a entrada em `slots` no seu `customizeTable`: o estado vazio (empty state), os cards ou o formulário de uma tabela específica. Cada `Component` é o próprio componente, importado por valor: o arquivo é executado apenas no navegador.

```tsx
// frontend/src/cms/products.tsx
import { customizeTable } from "@corabase/cms";
import type { products } from "../../../backend/schema/products";
import { ProductCustomForm } from "../components/ProductCustomForm";
import { ProductsEmptyState } from "../components/ProductsEmptyState";

export const productsCms = customizeTable<typeof products>("products", {
    slots: [
        // Replaces the product form.
        { slot: "row.form", Component: ProductCustomForm },
        // Wraps the empty state: it renders `OriginalComponent`.
        { slot: "collection.empty-state", Component: ProductsEmptyState }
    ]
});
```

O estado vazio recebe a coleção, se foi uma busca ou um filtro que a deixou vazia, e `OriginalComponent`:

```tsx
// frontend/src/components/ProductsEmptyState.tsx
import type { SlotComponentProps } from "@corabase/cms";

export function ProductsEmptyState({ OriginalComponent, ...props }: SlotComponentProps<"collection.empty-state">) {
    return (
        <div className="empty-state-wrapper">
            <OriginalComponent {...props} />
            {!props.isFiltered && <a href="/docs/import">Import your first products</a>}
        </div>
    );
}
```

Um caminho de string ou um thunk lazy `() => import(…)` em `Component` lança um erro quando o módulo é carregado, informando o que escrever em vez disso.

### Quando a aplicação e uma tabela preenchem o mesmo slot de parte

As entradas se compõem. As da aplicação (`<Corabase slots>` e as dos plugins, por `order`) são aplicadas primeiro à parte integrada, e as da tabela por cima do resultado:

| Aplicação | Tabela | O que é renderizado dentro dessa tabela |
|---|---|---|
| qualquer | nenhum | o que é renderizado em qualquer outro lugar: o componente da aplicação ou a parte integrada |
| nenhum | renderiza `OriginalComponent` | o componente da tabela em torno da parte integrada |
| qualquer | renderiza `OriginalComponent` | o componente da tabela em torno do da aplicação, que ele recebe como `OriginalComponent` |
| qualquer | o omite | somente o componente da tabela; ele substitui ambos |

Dessa forma, uma tabela pode adicionar algo ao redor de uma parte que sua aplicação já personaliza sem perder essa personalização. Para descartar a versão da aplicação em uma tabela, omita `OriginalComponent`.

---

## Os slots de parte

### Renderizados uma vez para a aplicação

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Estes vão em `<Corabase slots>` ou nos `slots` de um plugin.

| Slot | A parte |
|---|---|
| `shell.app-bar` | A barra de cabeçalho na parte superior da página |
| `shell.drawer` | O menu lateral principal retrátil de navegação |
| `navigation.item` | Um link dentro da barra lateral |
| `navigation.group` | Um cabeçalho de grupo de navegação retrátil na barra lateral |
| `home.page` | A página inicial no modo de conteúdo |
| `home.collection-card` | O card de uma coleção na página inicial |
| `studio.home` | A página inicial do Studio |
| `auth.login` | A tela exibida quando é necessário fazer login |

### Renderizados dentro de uma coleção

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Estes vão em `<Corabase slots>` (todas as tabelas) ou nos próprios `slots` de uma tabela.

| Slot | A parte |
|---|---|
| `collection.view` | A página completa da coleção |
| `collection.table` | A visualização em formato de planilha |
| `collection.card` | Um card da visualização em cards |
| `collection.empty-state` | O que uma coleção exibe quando não tem linhas |
| `collection.action-bar` | Os botões da barra de ferramentas acima da tabela ou dos cards |
| `collection.filter-field` | O campo de filtro de uma coluna |
| `row.form` | O formulário de uma linha, para criá-la ou editá-la |
| `form.action-bar` | A barra de salvar e cancelar do formulário |
| `row.detail` | A visualização somente leitura de uma linha |
| `row.side-panel` | O painel lateral que contém o formulário ou a visualização de detalhes de uma linha |
| `row.preview` | O chip de pré-visualização de uma referência |
| `row.missing-reference` | O que uma referência a uma linha ausente exibe |

Seu componente recebe o que foi passado à parte integrada, tipado pelo slot: `SlotComponentProps<"row.form">` de `@corabase/cms` são as props e `OriginalComponent`, e `SlotRegistry["row.form"]` apenas as props. A maioria delas também é exportada com seu próprio nome — `CollectionEmptyStateProps`, `FilterFieldBindingProps`, `RowFormBindingProps`, `RowFormActionsProps`, `CollectionTableBindingProps`, `DetailViewBindingProps`, `DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`, `NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) e `LoginViewProps` (`@corabase/app`).

### O que um componente de `collection.view` deve respeitar

`collection.view` é o que um `CollectionPanel` renderiza, de modo que as props do painel chegam ao seu componente como `CollectionViewBindingProps` (`@corabase/cms`), distribuídas sobre as da própria coleção. Um substituto que as ignore quebra todas as páginas que incorporam a coleção. Respeite pelo menos estas:

| Prop | O que o chamador espera |
|---|---|
| `collectionOverrides` | O que o chamador altera na coleção (um filtro fixo, uma ordenação, o modo de visualização), aplicado sobre a coleção registrada |
| `fields` | Apenas estas propriedades, nesta ordem: as colunas e os dados com os quais as linhas da lista e os cards são preenchidos |
| `highlightedIds` | Os IDs das linhas exibidas como selecionadas; `[]` para nenhuma |
| `onRowClick` | Chamado com a linha clicada, conforme enviada pelo servidor, e seu ID, em vez de abri-la. O próprio `onRowClick` do painel |

O painel também passa `viewMode` (o modo em que deve abrir), `toolbar` (a barra de ferramentas a ser exibida, `null` para nenhuma) e `title` (`false` para não exibir título), onde o chamador os definiu. A parte integrada lida com todos eles; um componente que renderiza `OriginalComponent` em vez de substituí-la pode simplesmente repassá-los diretamente.

Para começar a partir da parte integrada em vez de começar do zero, copie o código-fonte dela para o seu projeto e coloque a cópia no slot: todas as partes, com exceção de `collection.view`, `row.detail`, `studio.home` e o recurso de arrastar e soltar (drag-and-drop) da página inicial, compilam com importações de pacotes. Consulte [Copiando uma parte integrada](/docs/frontend/customizing#copying-a-built-in-part).

## Relacionados

- [Slots](/docs/frontend/slots/) — todos os slots, tanto os que adicionam algo a uma parte quanto estes
- [Theming & Branding](/docs/frontend/theming/) — reestilizando o admin com tokens em vez de componentes
- [Extending Corabase](/docs/frontend/extending/) — os pontos de extensão que não necessitam de um componente próprio
- [Custom Fields](/docs/frontend/custom-fields/) — substituindo o editor de uma propriedade em vez de uma parte
