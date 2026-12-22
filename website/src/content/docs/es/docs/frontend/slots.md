---
sourceHash: 2636345e59ab90d3
title: Slots
sidebar_label: Slots
description: Referencia de todos los slots de Corabase — los lugares con nombre donde va tu propio componente, junto a una parte integrada o en su lugar.
---

## Información general

Los slots son los lugares con nombre donde colocas tu propio componente React: una sola forma, una entrada `{ slot, Component }`, para todos los lugares. El nombre de cada slot tipa las props que recibe tu componente. Corabase tiene 46: 26 que añaden algo a una parte (la página de inicio, la navegación, las vistas de colecciones, los formularios de filas, la barra de la aplicación y más) y 20 [slots de parte](#slots-de-parte) que contienen una parte integrada, donde tu componente la reemplaza o la envuelve.

Cada slot de la siguiente tabla se renderiza. Si registras un componente para uno de ellos y no ves nada, el fallo está en tu componente o en sus props, no en el slot: `UNRENDERED_SLOTS` en `@corabase/cms-types` está vacío, y una prueba obtiene esa lista buscando puntos de renderizado, por lo que no es posible declarar un slot aquí sin tener uno.

## Uso

### A través de la prop `<Corabase>`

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

### A través de `customizeTable`, para una tabla

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Un slot dibujado dentro de una colección (`collection.*`, `row.*`, `form.*`,
`field.*`, `kanban.*`) también acepta componentes de los `slots` de una tabla, por encima
de los de la aplicación:

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### A través de un plugin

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
`order` controla el orden de renderizado: los valores más bajos se renderizan primero. El valor predeterminado es `50`.
:::

## Slots disponibles

#### Página de inicio

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Acciones en el encabezado de la página de inicio |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Tarjetas adicionales en la página de inicio |
| `home.children.start` | `PluginGenericProps` | Contenido al inicio de la página de inicio |
| `home.children.end` | `PluginGenericProps` | Contenido al final de la página de inicio |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Widget compacto dentro de una tarjeta de colección de la página de inicio |
| `home.collection.actions` | `PluginHomePageActionsProps` | Acciones en las tarjetas de colección de la página de inicio |

#### Navegación

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Debajo del logotipo en el panel lateral de navegación |
| `navigation.footer` | `NavigationSlotProps` | Encima del control para colapsar en la parte inferior del panel lateral |

#### Vista de colección

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | Acciones de la barra de herramientas del lado final (después de `Actions` de la colección) |
| `collection.actions.start` | `CollectionActionsProps` | Acciones de la barra de herramientas del lado inicial (junto a los filtros) |
| `collection.header.action` | `CollectionHeaderActionProps` | Botones de acción en el encabezado de columna |
| `collection.add-column` | `CollectionAddColumnProps` | Área de "Añadir columna" en el encabezado de la tabla |
| `collection.error` | `CollectionErrorProps` | Visualización del estado de error para una colección |
| `collection.toolbar` | `CollectionToolbarProps` | Widgets adicionales dentro de la fila de la barra de herramientas de la colección |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widgets encima de la tabla de la colección |

Cuando a un slot de colección se le pasa el `tableController` o el
`selectionController` de la vista, estos manejan las filas tal como las envía el servidor:
`tableController.rows` (con sus ids en las mismas posiciones en
`tableController.ids`, `loading`, `error` y el filtro, búsqueda y
ordenamiento de la barra de herramientas), y una selección por id — `selection` es
`{ type: "rows", ids, rows }` o `{ type: "query", query, excludedIds, count }`,
y `isSelected(id)` consulta sobre una fila específica.

#### Entidad / Formulario

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Acciones en la barra de acciones del formulario de la entidad. Recibe el `id` del registro (ausente mientras sea nuevo), `path`, `status`, `collection` y `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Acciones encima de la barra de acciones del formulario |
| `form.before` | `PluginFormActionProps` | Contenido antes del título/lista de campos del formulario |
| `form.after` | `PluginFormActionProps` | Contenido después de la lista de campos del formulario |
| `row.actions` | `RowActionsSlotProps` | Acciones por fila en tablas de colección, junto a las herramientas de fila integradas. Recibe la fila tal como la envía el servidor (`row`), su `id`, `path`, `collection`, el `selectionController` de la tabla y `context` |
| `field.before` | `RowFieldSlotProps` | UI inyectada antes de un campo de formulario individual. Recibe el `propertyKey` y `property` del campo, y el `path` e `id` del registro (ausente mientras sea nuevo) |
| `field.after` | `RowFieldSlotProps` | UI inyectada después de un campo de formulario individual |

#### Global / Shell

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Búsqueda entre colecciones, en la barra de la aplicación junto a las migas de pan |
| `shell.toolbar` | `ShellToolbarProps` | Acciones de nivel superior, al final de la barra de la aplicación |

:::note
Para un widget en la página de inicio, usa `home.children.start`, `home.children.end`,
`home.cards` o `home.card.widget` — esas son las cuatro posiciones de la página de inicio.
No existe `dashboard.widget`: solo recibía el contexto, por lo que no definía ninguna
posición en una página que ya tenía cuatro.

Para la interfaz de filtros junto a una tabla, usa `collection.toolbar` o
`collection.widgets`. No existe `collection.filter-panel`: el panel de administración no tiene
una barra lateral de filtros en la que pueda renderizarse.
:::

#### Kanban

| Slot | Tipo de props | Descripción |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | UI de configuración del tablero Kanban |
| `kanban.add-column` | `KanbanAddColumnProps` | "Añadir columna" en la vista kanban |

## Slots de parte

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Un slot de parte contiene una parte integrada. Cada contribución a él recibe las
props de la parte y, como `OriginalComponent`, aquello a lo que sustituye: renderízalo para
mantener la parte dentro de la tuya, omítelo para reemplazar la parte. Las contribuciones
se encadenan por `order`, primero las de la aplicación y encima las de una tabla. Lo que recibe cada una es
`SlotComponentProps<"row.form">`, más abajo. Consulta
[Reemplazar partes integradas](/docs/frontend/component-overrides).

| Slot | La parte |
|------|----------|
| `shell.app-bar` | La barra de encabezado en la parte superior de la página |
| `shell.drawer` | El panel lateral de navegación |
| `navigation.item` | Un enlace en el panel lateral |
| `navigation.group` | Un encabezado de grupo en el panel lateral |
| `home.page` | La página de inicio en modo de contenido |
| `home.collection-card` | La tarjeta de una colección en la página de inicio |
| `studio.home` | La página de inicio de Studio |
| `auth.login` | La pantalla de inicio de sesión |
| `collection.view` | La página completa de la colección |
| `collection.table` | La vista de hoja de cálculo |
| `collection.card` | Una tarjeta de la vista de tarjetas |
| `collection.empty-state` | Lo que muestra una colección cuando no tiene filas, o ninguna coincide |
| `collection.action-bar` | Los botones de la barra de herramientas |
| `collection.filter-field` | La entrada de filtro de una columna |
| `row.form` | El formulario de una fila |
| `form.action-bar` | La barra de guardar y cancelar del formulario |
| `row.detail` | La vista de solo lectura de una fila |
| `row.side-panel` | El panel lateral en el que se abre una fila |
| `row.preview` | El chip de vista previa de una referencia |
| `row.missing-reference` | Lo que muestra una referencia a una fila que no existe |

## Referencia de props de slots

Lo que un slot entrega a tu componente es `SlotComponentProps<"name">`, exportado
desde `@corabase/cms`: las props del slot, y `OriginalComponent` en el caso de un slot de
parte. Los tipos de props también se exportan con su propio nombre:

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Cada tipo de props proporciona acceso al contexto relevante para la ubicación del slot: metadatos de la colección, datos de la entidad, estado de navegación y más. Consulta las definiciones de tipos individuales para ver todos los detalles de las propiedades.

## Relacionado

- [Reemplazar partes integradas](/docs/frontend/component-overrides/) — los slots de parte, en profundidad
- [Extender Corabase](/docs/frontend/extending/) — el resto de la superficie de extensión
- [Plugins](/docs/plugins/) — distribuir contenido de slots como un plugin
