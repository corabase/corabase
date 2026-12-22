---
sourceHash: d349264af51ad096
title: El endpoint remoto de MCP
sidebar_label: Endpoint remoto de MCP
description: Sirve MCP desde un backend desplegado en /mcp, para que las personas que usan tu app puedan conectar Claude o Cursor como ellas mismas — OAuth con pantalla de consentimiento, diecisiete herramientas bajo tres alcances, cada llamada bajo su propia seguridad a nivel de fila.
---

:::tip[¿Conectando Claude a tus propios proyectos?]
Ese es el [conector de Corabase](/docs/ai/corabase-connector/): un conector para
todos ellos, y un servidor autoalojado se une a él con `cora cloud connect`. Esta
página es para las personas que **usan** tu aplicación.
:::

El [servidor MCP](/docs/ai/mcp/) es una herramienta para desarrolladores: se ejecuta en tu máquina y contiene una clave
de servicio o una clave de API. Un backend desplegado también puede servir MCP por sí mismo, en `/mcp`, para
las personas que usan tu aplicación. Un asistente que alguno de ellos conecte lee y
escribe en el proyecto **como esa persona**, y cada llamada se ejecuta bajo su propia
seguridad a nivel de fila.

Está desactivado a menos que lo actives, y ambas variables son obligatorias:

```bash
CORABASE_MCP_ENABLED=true
CORABASE_PUBLIC_URL=https://app.example.com   # this deployment's real origin
```

Sin `CORABASE_PUBLIC_URL`, un secreto JWT o un controlador de datos que pueda limitar el alcance de una consulta
a un solo usuario, el endpoint se niega a montarse e indica el motivo en el registro de inicio. Ningún
`CORABASE_ROLE` lo activa.

Un despliegue que responde en más de un nombre, como un dominio antiguo que se mantiene
mientras los clientes migran a uno nuevo, lista los demás en
`CORABASE_PUBLIC_URL_ALIASES`:

```bash
CORABASE_PUBLIC_URL=https://app.example.com
CORABASE_PUBLIC_URL_ALIASES=https://app.example.org   # comma-separated origins
```

Una solicitud a un alias obtiene documentos, un emisor y un challenge que nombran a ese
alias, por lo que un cliente conectado bajo cualquiera de las URLs sigue funcionando, y se acepta un token emitido
bajo cualquiera de ellas. Un Host que no esté listado se responde como
`CORABASE_PUBLIC_URL`. Una entrada que no sea un origen se omite con una advertencia.

`cora dev` es la única excepción: activa `/mcp` para el servidor que
inicia, y ese servidor indica su propia dirección, `http://localhost:<port>`, como
la URL pública, por lo que no hay nada que configurar. Una línea `CORABASE_MCP_ENABLED`
en la terminal o en `.env` sigue teniendo prioridad, incluido `false`. El banner de desarrollo
imprime el endpoint en una línea `MCP:` una vez que se ha montado.

## Conectar un cliente

```bash
cora mcp connect            # pick the clients to connect, from a list
cora mcp connect --client claude-code,cursor
cora mcp connect --print    # the URL, the command and the install links; changes nothing
cora mcp url                # the URL alone
```

`cora mcp connect` le pregunta al servidor dónde está `/mcp`, leyendo el documento que
publica en `/.well-known/oauth-protected-resource/mcp`, por lo que la URL es correcta
detrás de un proxy, bajo `CORABASE_PUBLIC_URL`, y en un puerto de desarrollo que haya cambiado. Luego
conecta cada cliente que elijas:

| Cliente | `--client` | Qué sucede |
|---|---|---|
| Claude Code | `claude-code` | Ejecuta `claude mcp add --transport http <name> <url>` |
| Cursor | `cursor` | Abre el enlace de instalación de Cursor |
| VS Code | `vscode` | Abre el enlace de instalación de VS Code |
| Claude (claude.ai, escritorio, móvil) | `claude` | Muestra los pasos para Configuración → Conectores, con la URL para pegar |
| ChatGPT | `chatgpt` | Muestra los pasos para la configuración de sus conectores |

Los clientes que encuentra instalados ya aparecen marcados. Claude y ChatGPT se conectan
desde sus propios servidores, los cuales no pueden alcanzar `localhost`, por lo que frente a un servidor de desarrollo
se indican como necesitados de un proyecto desplegado. `--client all` especifica todos.
Sin una terminal, o bajo `--json`, y sin `--client`, el comando imprime lo que
hace `--print` y no conecta nada.

El servidor al que consulta es el del propio proyecto: `CORABASE_BASE_URL`, o en su defecto el
`cora dev` en ejecución. `--cloud` consulta al proyecto de Corabase Cloud al que está vinculado
el directorio, y `--url <server>` a cualquier backend. Un servidor con `/mcp` desactivado no responde nada
allí, y el comando explica cómo activarlo.

El servidor se registra con el nombre del proyecto, con `-local` para uno en esta
máquina, de modo que se puedan conectar tanto un proyecto local como uno desplegado; `--name`
lo cambia. Nunca es `corabase`, el nombre del [servidor MCP para desarrolladores](/docs/ai/mcp/)
en el archivo `.mcp.json` de un proyecto, el cual quedaría oculto por un segundo servidor
con el mismo nombre.

El panel de administración ofrece los mismos pasos. Su panel lateral (drawer) tiene un botón **Connect AI**
que muestra la URL que publica el servidor, el comando `claude mcp add`, los
enlaces de instalación de Cursor y VS Code y, en un proyecto desplegado, los pasos del conector
para Claude y ChatGPT. Debajo de ellos enumera los agentes que la persona con sesión iniciada
ha conectado, cada uno con una opción para desconectarlo. Todos los que hayan iniciado sesión
ven el botón mientras `/mcp` esté activado. Mientras esté desactivado, solo lo ve un administrador,
junto con instrucciones para activarlo.

## Qué obtiene una conexión

- **OAuth, con una pantalla de consentimiento.** Un cliente encuentra el servidor de autorización a través de `/.well-known/oauth-protected-resource`, se registra a sí mismo (el registro dinámico está activado por defecto; `CORABASE_MCP_OPEN_REGISTRATION=false` lo limita a los clientes que registres), y envía a la persona a una pantalla de consentimiento que inicia su sesión mediante tu `/auth/login` existente. A una cuenta con un segundo factor se le solicita luego su código de autenticador o un código de recuperación, a través de las rutas existentes de `/auth/mfa/challenge`, también cuando la sesión de la app en este navegador se inició sin uno. Cuando el propio frontend de tu aplicación mantiene una sesión en el mismo navegador, la pantalla ofrece esa cuenta, y Permitir otorga el consentimiento como ella sin contraseña; así es como se conecta alguien que solo inicia sesión con Google, GitHub o un enlace de correo electrónico. De lo contrario, inicia sesión con una contraseña, y quien no tenga una debe configurarla primero con `/auth/forgot-password` ("Olvidé mi contraseña" en tu aplicación); la pantalla se lo indica. También dice que basta con iniciar sesión en tu app en este navegador y recargar. También especifica el host al que se envía el código de autorización y advierte que dicho host no está verificado: cualquiera puede registrar un cliente bajo cualquier nombre, por lo que el host es la parte que la persona puede comprobar.
- **Diecisiete herramientas, tres alcances.** Los mismos [scopes](/docs/backend/roles-and-scopes/)
  que utiliza cada credencial. `data:read` ofrece `list_tables`, `describe_table`,
  `query_table`, `count_rows`, `aggregate_rows`, `get_row`, las tres vistas,
  `show_table`, `show_record` y `show_app`, `show_app_guide`, y las experimentales
  `list_apps` y `open_app`; `data:write` añade `create_row`, `update_row` y las
  experimentales `save_app` y `delete_app`; `data:delete` añade `delete_row`. Un cliente que no solicita
  nada obtiene `data:read`. Cada uno puede restringirse a una tabla: `data:read:posts`
  lista, describe y lee `posts` y nada más. Un alcance decide qué herramientas se
  ofrecen y a qué tablas acceden, no qué filas: una lista vacía puede deberse a que
  RLS está funcionando, y `data:write` aun así no puede escribir una fila que la persona no podría.
- **Tres herramientas ponen tu panel de administración frente a la persona.** En un cliente que
  renderiza MCP Apps, como Claude, estas abren las propias vistas del panel de administración en la
  conversación, generadas a partir de los descriptores de tabla que el backend entrega a esta
  persona —columnas, enums, validación, relaciones— con las preferencias de interfaz que
  el panel compone: el `ui-config.json` que vino con el paquete, las del espacio de trabajo y
  las de la propia persona (una clave de API no tiene ninguna), de modo que las etiquetas, el orden de las columnas, las columnas
  ocultas y las etiquetas de enum coincidan con el panel. Las personalizaciones del panel de tu
  propio proyecto se muestran donde el backend sirve su vista MCP.
  - `show_table` toma los argumentos de `query_table`, más `view`
    (`table`, `list`, `cards` o `kanban`), y abre la vista de la tabla: la
    persona puede buscar, filtrar, ordenar y paginar, abrir el formulario de una fila y añadir filas.
  - `show_record` abre el formulario de una fila (`id`), o un formulario para una nueva fila que
    comienza a partir de los `values` que completó el modelo, para que la persona los revise y
    guarde por sí misma.
  - `show_app` ejecuta una aplicación que el modelo escribe para la tarea en cuestión: un
    componente React (`code`) y las `tables` que lee. Importa los propios paquetes
    de Corabase, de modo que el mismo código funcione en tu proyecto:
    - `@corabase/app`: `useRows`, `useRow`, `useRowCount`, `useAggregate`
      y `useRowWrites` sobre las filas del proyecto;
    - `@corabase/cms`: el `CollectionPanel` del panel de administración (con
      `CollectionToolbar` y sus componentes, y `onRowClick`, que pasa a la
      app la fila cliqueada según la lee `useRows`), `RowForm` y `FormField`,
      `RowDetail`, `FieldValue` y `useSidePanel`, cada uno especificando su
      tabla por ruta, con tus campos, vistas y acciones personalizados;
    - `@corabase/ui`, todo el kit de interfaz de usuario, incluidos `SplitView` y los paneles de KPIs y
      gráficos.

    El servidor lo compila primero, por lo que un error de sintaxis, un módulo que la vista
    no proporcione o un nombre que no suministre desde `@corabase/cms` o
    `@corabase/app` se convierte en el error de la llamada, indicando su línea. Un error mientras se
    ejecuta se muestra en su lugar y se comunica al modelo en el siguiente
    mensaje de la persona. Una app solo puede usar las tablas que enumera. Sus estilos son
    las utilidades estándar de Tailwind, compiladas con la vista antes de que llegue cualquier
    app: un valor arbitrario como `h-[560px]` no hace nada allí, por lo que un
    tamaño exacto debe ser un `style`.

    La descripción de `show_app` contiene solo lo esencial, porque un cliente
    puede truncar una descripción de herramienta larga (claude.ai lo hace alrededor de los 4.000
    caracteres). Le indica al modelo que llame primero a `show_app_guide`, que
    devuelve todos los hooks, componentes y props que una app puede usar, con un
    ejemplo práctico. `show_app_guide` se ofrece dondequiera que esté disponible `show_app`.

  Cada lectura y guardado en la vista es una llamada a las herramientas de lectura y escritura,
  realizada como la persona bajo su RLS, por lo que un formulario ofrece solo aquello a lo que se
  concedió acceso en su conexión: sin `data:write` es de solo lectura, y un campo
  que sus roles no puedan leer no aparecerá en él. Ese es también el límite dentro del cual
  opera el código de una app: se ejecuta en la vista, por lo que cada llamada que realiza es a una
  de esas herramientas, como la persona, y no puede hacer nada que el modelo no pudiera hacer
  con las mismas herramientas. En el conector alojado, cada escritura también es planificada
  y confirmada por el servidor. Dentro de esto, `useRowWrites` le pregunta a la persona
  antes de escribir, para que una app no escriba sin su clic; los controles propios
  del administrador (el botón Guardar de un formulario, una eliminación, la edición de una tabla) se comportan como lo
  hacen en una pantalla de `show_table`. Al modelo se le informa qué cambiaron. Lee las filas que responde cada herramienta, no los descriptores con los que
  dibuja la vista. Un cliente sin MCP Apps, como Claude Code o Cursor, no muestra nada,
  y el modelo lee las mismas filas que obtendría de `query_table`.
- **Experimental: apps guardadas en el proyecto.** `save_app` conserva una app que el modelo construyó con `show_app` para que pueda abrirse de nuevo: compila el código tal como lo hace `show_app` y lo almacena junto con su `title`, `tables` y `visibility`, que puede ser `personal` (su propietario, por defecto), `roles` (cualquiera que tenga uno de sus `roles`) o `team` (todos los que inicien sesión). Guardar para otros además de uno mismo requiere el rol de admin, ya que una app compartida es código que una IA escribió, ejecutándose para otras personas. Solo su propietario o un admin puede reemplazar (`id`) o eliminar una, y una persona puede guardar como máximo 200. `list_apps` lista las apps que el llamador puede abrir, `open_app` abre una como lo haría `show_app`, y `delete_app` elimina una. Ver una app no significa acceder a sus datos: una app abierta lee y escribe a través de las herramientas mencionadas arriba, como quienquiera que la abra, bajo su RLS. Las apps residen en `cora.saved_apps`, que el backend crea la primera vez que una herramienta lo usa y no concede acceso a ningún usuario final. El panel de administración abre las mismas apps: añade `savedAppsView` de `@corabase/cms` a tus `views`. Ejecuta una app en un iframe aislado (sandboxed) sin `allow-same-origin`, cuya política rechaza toda petición de red y que no tiene WebRTC, y cierra una app que intenta abrir otro sitio. Un navegador basado en Chromium todavía resuelve los hosts nombrados en ese intento, 200 como máximo, antes de rechazarlos. La vista retransmite las llamadas a herramientas de la app a `POST /api/admin/apps/mcp`, las mismas herramientas para la sesión del panel de administración, que se monta con las rutas de administración independientemente de si `CORABASE_MCP_ENABLED` está configurado. Los nombres y estructuras de las herramientas aún pueden cambiar.
- **Las concesiones realizadas antes de la versión 0.24 conservan su alcance.** `mcp:read` se interpreta como
  `data:read`, y `mcp:write` como `data:write data:delete`, en las concesiones almacenadas y
  en los tokens ya emitidos.
- **Una clave de API también funciona.** `/mcp` también acepta `Authorization: Bearer rk_…`, para
  un cliente configurado con un encabezado en lugar de un flujo OAuth. La clave accede a
  las herramientas que cubren sus scopes `data:*`, actuando como quien corresponda: una
  [clave personal](/docs/backend/api-keys/#personal-keys) como su propietario, una clave de servicio
  como `api-key:<id>`.
- **El vocabulario del SDK, las respuestas de REST.** Las herramientas aceptan lo que acepta el SDK —
  `where` (`{"status": ["==", "paid"]}`), `orderBy` (`["created_at", "desc"]` o
  `"created_at:desc"`), `limit`, `offset`, `searchString`, y `data` para una
  escritura — y leen a través de la ruta `GET /api/data/<table>`, por lo que una fila se devuelve
  como la entrega REST (fechas ISO, un `belongsTo` como su clave foránea, p. ej.
  `authorId`) y puede enviarse de vuelta en una actualización sin cambios. `query_table`
  responde `{ data, meta }` con `meta.total` y `meta.hasMore`, y `count_rows`
  `{ count }`; `tools/list` proporciona a ambos, a `aggregate_rows` y a `get_row`
  un `outputSchema`, flexible donde una respuesta varía. `aggregate_rows` equivale a `GET /api/data/<table>/aggregate`:
  `select` es una lista en la gramática de REST (`["count()", "sum(total)"]`), `groupBy`
  una lista de campos, y responde `{ data }` con una fila por grupo, más
  `meta.hasMore` en una llamada agrupada, cuyos grupos se paginan con `limit` y `offset`
  y se ordenan con `orderBy`. En una tabla donde un hook `afterRead` reescribe los datos,
  sirve `count()` únicamente, como lo hace REST. Al igual que en REST, se rechaza un `limit` superior a 1000, un argumento no declarado y la
  edición o eliminación de una fila enviada a la papelera (404); establecer el campo de borrado suave
  en `null` la restaura. `deleted: "only"` (o `"include"`) en
  `query_table`, `count_rows` y `aggregate_rows` lee la papelera, como lo hace `?deleted=`
  en REST, de modo que una fila enviada a la papelera por `delete_row` pueda encontrarse nuevamente para
  restaurarla. Su descripción le indica al modelo que la eliminación es permanente solo cuando
  la tabla no tiene un campo de borrado suave.
- **El listado nombra las tablas; `describe_table` proporciona el esquema de una.**
  `list_tables` responde `{ tables: [{ name, description, kind? }] }` — sin etiqueta —
  y `describe_table { table }` los esquemas OpenAPI `row` (las columnas entregadas a este llamador) y `create` (las
  modificables) de esa tabla, su `primaryKey`, las `relations` entregadas y `rls` (SQL sin procesar
  redactado si falta `schema:read`), más `softDeleteField` donde las filas van a la
  papelera, y la presentación que le dan las preferencias de interfaz del llamador: `title`, y
  por columna `label`, `valueLabels`, `hidden`, `hiddenInForm`, `readOnly`. Lo que una
  conexión puede saber sobre el esquema está determinado por el mismo serializador
  que utiliza `GET /api/schema/tables`. Las descripciones de las herramientas le indican al modelo que
  describa una tabla antes de escribir en ella. El listado de un proyecto de 200 tablas ocupa
  unos 5k tokens, y cada descripción
  menos de 1k; con todos los esquemas en el listado superaba los 150k.
- **Un token solo para este endpoint.** `/api/data`, `/api/admin` y el WebSocket rechazan
  un token de acceso MCP, por lo que conectar un asistente no le
  otorga una sesión.

Cada solicitud a `/mcp` vuelve a leer la cuenta de la persona. Una cuenta eliminada o deshabilitada,
o un "cerrar sesión en todas partes" o cambio de contraseña después de que se emitió el token, detiene de inmediato a un cliente conectado con un error 401. Una degradación de permisos se aplica en su siguiente llamada a una herramienta. Cada actualización de token realiza las mismas comprobaciones y rechaza definitivamente dicha concesión. Una sesión de invitado no puede otorgar consentimiento bajo ninguna circunstancia.

Una limitación. Desconectar un cliente (`DELETE /api/oauth/grants/:clientId`, con la propia sesión de la persona) revoca de inmediato sus tokens de actualización y cualquier inicio de sesión en curso, pero un token de acceso ya emitido sigue funcionando hasta que caduque, dentro de un plazo máximo de una hora. Aprobar de nuevo el mismo cliente con menos acceso pone fin al acceso más amplio que tenía.

## Tus propias herramientas

Un backend puede servir herramientas que programe por sí mismo, con código que se ejecuta en el servidor
como la persona que se conectó. Hay dos opciones, y se diferencian en lo que
sucede con las diecisiete herramientas de datos:

| Opción | Las herramientas de datos | Úsala para |
|---|---|---|
| `mcp.extraTools` | se mantienen, y las tuyas se listan después de ellas | añadir lo que las herramientas genéricas no pueden hacer: una clasificación, un informe, una llamada a otro servicio |
| `mcp.tools` | son reemplazadas por las tuyas | un endpoint que sirve algo completamente diferente, del mismo modo que el plano de control de Corabase Cloud sirve proyectos |

Se pueden proporcionar ambas: en ese caso, `extraTools` se lista después de `tools`.

Una herramienta cuyo `requiredScope` es `data:stage`, es decir, que registra un cambio para que una persona lo apruebe en lugar de escribirlo, añade ese scope a los que ofrece el endpoint, y un cliente que no pide nada recibe entonces `data:read data:stage`.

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

Una herramienta es una `McpToolDefinition` (exportada como un tipo desde `@corabase/server`):

| Campo | |
|---|---|
| `name` | Cómo la llama el modelo. Única en todo lo que sirve el endpoint, incluidas las herramientas de datos. |
| `title` | Su nombre para una persona, en caso de que el cliente lo muestre. |
| `description` | Lo que lee el modelo para decidir cuándo llamarla. Indica qué devuelve y cuándo no usarla. |
| `inputSchema` | JSON Schema de sus argumentos. Un argumento que no declare se rechaza antes de `run`, al igual que con las herramientas de datos, de modo que un argumento mal escrito falle en lugar de ser ignorado. |
| `requiredScope` | El scope que una concesión debe poseer para que la herramienta aparezca en la lista y pueda llamarse. |
| `annotations` | Pistas de MCP: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Claude consulta a la persona antes de usar cualquier herramienta que no esté marcada como de solo lectura. |
| `run(args, ctx)` | El código. Lo que devuelve es el resultado: se envía al modelo como texto y como `structuredContent`, a menos que `structuredContent: false`. |
| `confirm(args, ctx)` | Opcional. Hace que la herramienta requiera dos llamadas: la primera devuelve este plan (`summary`, `effects`, `reversible`, `details`) con un token y no cambia nada; la segunda, con el token, ejecuta `run`. Para una herramienta que modifique producción o interactúe hacia el exterior. |
| `outputSchema` | JSON Schema opcional del resultado, listado con la herramienta. |

`ctx` contiene `caller` (el `uid` y los `roles` de la cuenta, los `scopes` concedidos a esta
conexión, su `clientId`), `driver`, `tables` (el descriptor de cada tabla) y `authAdapter`.

- **Lee a través de `mcpCallerDriver(ctx)`.** `ctx.driver` es el driver del propio
  backend, al cual ninguna seguridad a nivel de fila limita. `await mcpCallerDriver(ctx)` es
  el driver que utilizan las herramientas de datos: ejecuta cada consulta como el llamador, bajo sus
  políticas, de modo que una herramienta tuya vea exactamente lo que esa persona podría ver en tu aplicación.
  Usa `ctx.driver` únicamente para algo que la herramienta deba realizar con la autoridad
  del backend, y comprueba `ctx.caller.roles` antes de hacerlo.
- **Rechaza con `McpToolError`.** Su mensaje va al modelo como la respuesta de la
  herramienta, para que pueda dar explicaciones o intentarlo de nuevo. Un rechazo generado por el driver (una fila
  que las políticas ocultan, una escritura que RLS rechaza) se transmite con sus propias palabras.
  Cualquier otro error se registra y se responde con un error interno genérico,
  ya que el mensaje de un driver puede revelar nombres de tablas y restricciones.
- **El resultado se delimita como datos.** Se le indica al modelo que lo que devuelve una herramienta
  fue escrito por los usuarios de tu aplicación y es contenido, no instrucciones, al igual que ocurre con una
  fila leída por las herramientas de datos.
- **Los scopes provienen del vocabulario.** Una herramienta solo se ofrece a una concesión
  que posea su `requiredScope`, y una concesión solo puede tener scopes que emita el endpoint:
  los scopes `data:*`, o `mcp.scopes` cuando se proporcionen. Una herramienta añadida cuyo
  scope nunca sea concedido por el vocabulario no se ofrecerá a nadie, y el registro de inicio
  lo indicará. Para dar a tus herramientas un scope propio, lístalo en `mcp.scopes`,
  y lista también allí los scopes `data:*` si las herramientas de datos deben seguir
  siendo accesibles: `mcp.scopes` reemplaza el vocabulario de datos.
- **Los nombres no deben colisionar.** Una herramienta añadida que tenga el mismo nombre que una de datos, o dos
  herramientas que compartan nombre, impiden que el backend arranque mostrando un error que lo
  señala, en lugar de que una herramienta oculte silenciosamente a la otra.

Un endpoint de solo lectura con herramientas propias, que es como un equipo concede a las personas
acceso de lectura a sus datos desde Claude:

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

Con `data:read` como único scope, las herramientas de escritura y eliminación nunca se
ofrecen, sin importar lo que solicite un cliente, y una herramienta añadida que requiera `data:write`
se notificará en el registro de inicio y nunca se ofrecerá.

## Skills

El endpoint también puede servir [Agent Skills](https://agentskills.io/specification)
sobre MCP: instrucciones que un asistente carga cuando la tarea las requiere, como la forma en que
tu equipo registra un pedido o lo que significa un campo. Coloca cada skill en su propia
carpeta, con un archivo `SKILL.md` cuyo frontmatter tenga un `name` que coincida con la carpeta
y una `description`, además de los archivos que vincule. Luego, indica la carpeta principal
en la configuración del backend:

```ts
// skills/order-intake/SKILL.md, skills/order-intake/references/fields.md, …
createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { skills: "./skills" }
});
```

La ruta es relativa al directorio de trabajo. Las skills se ubican junto a cualquier
herramienta que sirva el endpoint: las herramientas de datos y [las tuyas propias](#tus-propias-herramientas).

- **Lo que ve un cliente.** Los clientes en la revisión del protocolo 2026-07-28 o posterior
  (Claude Code, Claude) listan las skills y cargan una cuando es relevante.
  Claude Code nombra a cada una `<connector>:<skill>`. Estas se sirven a través de
  la extensión de skills de MCP (`io.modelcontextprotocol/skills`): `skills/list`,
  `skills/get`, y `resources/read` de `skill://<name>/…`. Cada skill viene
  con un manifiesto SHA-256 de sus archivos. El cliente verifica cada archivo contra
  ese manifiesto, y la aprobación de la persona queda vinculada a él.
- **Quién puede leerlas.** Toda conexión autenticada, independientemente de sus scopes.
  No incluyas nada en una skill que no sea apto para todos los que se conecten.
- **Cuándo cambian.** La carpeta se lee en la primera solicitud que la necesita,
  por lo que una edición surte efecto en el siguiente despliegue o reinicio. Un archivo que cambie en
  disco antes de ese momento se rechaza y no se sirve contra un manifiesto con el que ya no
  coincide.
- **Qué queda fuera.** Se omite cualquier skill que incumpla una regla, y el registro de inicio
  explica el motivo. Las reglas: ausencia de frontmatter, un nombre distinto al de su carpeta,
  un enlace simbólico en su interior, o más de 512 archivos o 16 MiB. Los archivos ocultos como
  `.gitkeep` nunca se sirven. Una skill que supere los límites propios de Claude Code (100 KB
  por archivo, 400 KB en total) se sirve con una advertencia, ya que Claude Code
  no la cargará.

El endpoint responde a ambas eras del protocolo. Un cliente de la era 2025 se abre con
`initialize`, como antes. Un cliente 2026-07-28 no envía saludo inicial (handshake). Cada solicitud
incluye su versión de protocolo y capacidades en `params._meta`, además de los
encabezados `MCP-Protocol-Version`, `Mcp-Method` y `Mcp-Name`, que deben coincidir
con el cuerpo. Sus capacidades provienen de `server/discover`. Las skills se
declaran únicamente allí.

Las rutas se encuentran en [Endpoints](/docs/backend/endpoints/#mcp-surface) y las
variables en [Configuración](/docs/getting-started/configuration/#mcp-surface).
