---
sourceHash: c09751b598f728a2
title: Reemplazar partes integradas
sidebar_label: Reemplazar partes integradas
description: Coloque su propio componente en un slot de parte para reemplazar o envolver una parte integrada del panel de administración, para toda la aplicación o para una tabla.
---

## Descripción general

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Cada parte que el panel de administración dibuja por sí mismo —la barra de la
aplicación, el drawer, la página de inicio, la pantalla de inicio de sesión, la
tabla de una colección, el formulario de una fila— ocupa un **slot de parte**.
Usted coloca un componente ahí del mismo modo que en cualquier otro
[slot](/docs/frontend/slots/): una entrada `{ slot, Component }` en una lista
`slots`. El nombre del slot determina el tipo de lo que recibe su componente.

Un componente en un slot de parte ocupa el lugar de la parte. Recibe las props
de la parte y, como `OriginalComponent`, aquello a lo que sustituye:

- **Omita `OriginalComponent`** y su componente reemplaza la parte.
- **Renderice `OriginalComponent`** y su componente la envuelve: la parte
  integrada, con su propio diseño o lógica alrededor.

Para cambiar únicamente la *apariencia* del panel de administración (color,
fuentes, esquinas redondeadas, logotipo), no necesita un componente: consulte
[Temas y personalización de marca](/docs/frontend/theming).

Un slot de parte toma componentes de toda la aplicación (`<Corabase slots>`, o
los `slots` de un plugin) y, para las partes que se dibujan dentro de una
colección, de una sola tabla (`slots` en su `customizeTable`).

---

## Para toda la aplicación

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Pase las entradas al proveedor raíz `<Corabase>`, junto a cualquier otro slot.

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

## Para una tabla

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Para cambiar una parte solo en una tabla, coloque la entrada en `slots` dentro
de su `customizeTable`: el estado vacío, las tarjetas o el formulario de una
tabla en particular. Cada `Component` es el componente en sí, importado por
valor: el archivo solo se ejecuta en el navegador.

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

El estado vacío recibe la colección, si fue una búsqueda o un filtro lo que la
dejó vacía, y `OriginalComponent`:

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

Una ruta en cadena de texto o un thunk diferido `() => import(…)` en `Component` generará un error al cargar el módulo, indicando qué escribir en su lugar.

### Cuando la aplicación y una tabla llenan el mismo slot de parte

Las entradas se componen. Las de la aplicación (`<Corabase slots>` y las de los
plugins, por `order`) se aplican primero a la parte integrada, y las de la tabla
encima del resultado:

| Aplicación | Tabla | Qué se renderiza dentro de esa tabla |
|---|---|---|
| cualquiera | ninguno | lo que se renderiza en cualquier otro lugar: el componente de la aplicación o la parte integrada |
| ninguno | renderiza `OriginalComponent` | el componente de la tabla alrededor de la parte integrada |
| cualquiera | renderiza `OriginalComponent` | el componente de la tabla alrededor del de la aplicación, que recibe como `OriginalComponent` |
| cualquiera | lo omite | solo el componente de la tabla; reemplaza a ambos |

De este modo, una tabla puede agregar algo alrededor de una parte que su
aplicación ya personaliza sin perder esa personalización. Para descartar la
versión de la aplicación en una tabla, omita `OriginalComponent`.

---

## Los slots de parte

### Dibujados una vez para la aplicación

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Estos van en `<Corabase slots>` o en los `slots` de un plugin.

| Slot | La parte |
|---|---|
| `shell.app-bar` | La barra de encabezado en la parte superior de la página |
| `shell.drawer` | El menú lateral desplegable principal de navegación |
| `navigation.item` | Un enlace dentro de la barra lateral |
| `navigation.group` | Un encabezado de grupo de navegación plegable en la barra lateral |
| `home.page` | La página de inicio en modo de contenido |
| `home.collection-card` | La tarjeta de una colección en la página de inicio |
| `studio.home` | La página de inicio de Studio |
| `auth.login` | La pantalla que se muestra cuando hace falta iniciar sesión |

### Dibujados dentro de una colección

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Estos van en `<Corabase slots>` (todas las tablas) o en los propios `slots` de una tabla.

| Slot | La parte |
|---|---|
| `collection.view` | La página completa de la colección |
| `collection.table` | La vista estilo hoja de cálculo |
| `collection.card` | Una tarjeta de la vista de tarjetas |
| `collection.empty-state` | Lo que muestra una colección cuando no tiene filas |
| `collection.action-bar` | Los botones de la barra de herramientas sobre la tabla o las tarjetas |
| `collection.filter-field` | La entrada de filtro de una columna |
| `row.form` | El formulario de una fila, para crearla o editarla |
| `form.action-bar` | La barra de guardar y cancelar del formulario |
| `row.detail` | La vista de solo lectura de una fila |
| `row.side-panel` | El panel lateral que contiene el formulario o la vista de detalle de una fila |
| `row.preview` | El chip de vista previa de una referencia |
| `row.missing-reference` | Lo que muestra una referencia a una fila que no existe |

Su componente recibe lo que se le entregó a la parte integrada, tipado por el
slot: `SlotComponentProps<"row.form">` de `@corabase/cms` son las props y
`OriginalComponent`, y `SlotRegistry["row.form"]` solo las props. La mayoría
también se exportan con su propio nombre: `CollectionEmptyStateProps`,
`FilterFieldBindingProps`, `RowFormBindingProps`, `RowFormActionsProps`,
`CollectionTableBindingProps`, `DetailViewBindingProps`,
`DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`,
`NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) y
`LoginViewProps` (`@corabase/app`).

### Lo que debe respetar un componente de `collection.view`

`collection.view` es lo que dibuja un `CollectionPanel`, por lo que las props del panel llegan
a su componente como `CollectionViewBindingProps` (`@corabase/cms`), propagadas sobre las
propias de la colección. Un reemplazo que las ignore romperá cada página que inserte
la colección. Respete al menos estas:

| Prop | Lo que el llamador espera |
|---|---|
| `collectionOverrides` | Lo que el llamador cambia acerca de la colección (un filtro fijo, un ordenamiento, el modo de vista), aplicado sobre la colección registrada |
| `fields` | Solo estas propiedades, en este orden: las columnas y los datos con los que se llenan las filas de listas y tarjetas |
| `highlightedIds` | Los IDs de las filas representadas como seleccionadas; `[]` para ninguno |
| `onRowClick` | Se llama con la fila clickeada, tal como la envía el servidor, y su ID, en lugar de abrirla. Es el propio `onRowClick` del panel |

El panel también pasa `viewMode` (el modo en el que abrir), `toolbar` (la barra de herramientas
a dibujar, `null` para ninguna) y `title` (`false` para no dibujar título), cuando quien
lo invoca los ha definido. La parte integrada maneja todos ellos; un componente
que renderiza `OriginalComponent` en lugar de reemplazarla puede pasarlos
directamente.

Para comenzar desde la parte integrada en lugar de hacerlo desde cero, copie su código fuente en
su proyecto y coloque la copia en el slot: cada parte, excepto `collection.view`,
`row.detail`, `studio.home` y el arrastrar y soltar (drag-and-drop) de la página de
inicio, compila con importaciones de paquetes. Consulte
[Copia de una parte integrada](/docs/frontend/customizing#copying-a-built-in-part).

## Relacionado

- [Slots](/docs/frontend/slots/) — todos los slots, tanto los que agregan algo a una parte como estos
- [Temas y personalización de marca](/docs/frontend/theming/) — rediseño del panel de administración con tokens en lugar de componentes
- [Extensión de Corabase](/docs/frontend/extending/) — puntos de extensión que no requieren un componente propio
- [Campos personalizados](/docs/frontend/custom-fields/) — reemplazo del editor de una sola propiedad en lugar de una parte
