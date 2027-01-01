---
sourceHash: 949cde2490653c77
slug: es/docs/compatibility
title: Compatibilidad
description: Lo que Corabase promete entre versiones y lo que no — los seis contratos versionados, cómo falla cada uno y qué puede seguir cambiando en una versión menor.
---

Lo que Corabase promete entre versiones y lo que no.

Este es el documento que se debe leer antes de cambiar cualquier cosa de la que ya
dependa un proyecto desplegado o un tenant activo de Corabase Cloud. También es la
respuesta honesta a "¿si construyo sobre Corabase hoy, qué dejará de funcionar más adelante?".

## Qué significa "beta" aquí

Corabase está en beta pública. La mayoría de los proyectos usan esa palabra para dar
a entender que "cualquier cosa puede romperse", lo cual no le dice nada al lector
con lo que pueda planificar; así que esta es la línea que este proyecto realmente traza:

> **La API contra la que escribes puede cambiar en una versión menor, con una entrada en el registro de cambios (changelog).
> Tus datos no pueden romperse en silencio.**

La primera mitad es el comportamiento habitual de `0.x` y se describe más abajo.
La segunda mitad es la parte que vale la pena revisar, porque es una afirmación sobre
mecanismos más que sobre intenciones: los contratos versionados de la siguiente
sección están estampados en un artefacto o en una base de datos, cada uno se comprueba
en el arranque o en la ingesta, y cada uno **falla de forma ruidosa y específica**
en lugar de degradarse. Una aplicación de esquema (push) que eliminaría una columna
es rechazada por una barrera destructiva
(`packages/server-postgres/test/e2e/db-push-safety.test.ts`), y la ruta de actualización
en sí es una prueba: `upgrade-e2e.test.ts` restaura las bases de datos tal como las
dejaron las versiones anteriores, ejecuta la ruta de migración actual sobre cada una
de ellas y valida que las filas sobrevivan, no solo que el arranque haya tenido éxito.

Lo que beta sí significa: aún faltan características, algunos subsistemas son más
recientes que otros, y la forma de una aspereza o limitación es que algo esté ausente
o sea incómodo, no que corrompa algo en silencio. Cuáles subsistemas son cuáles se
publica y fecha en lugar de dejarse para descubrir sobre la marcha; la siguiente
tabla es esa publicación.

## Nivel de preparación por subsistema

**Última revisión: 15 de diciembre de 2026, frente a 0.42.0.** Vuelve a leerlo en
cada versión menor; una clasificación que no se haya movido en tres versiones está
consolidada o se ha olvidado, y esta nota está aquí para que se compruebe la diferencia.

Las tres clasificaciones significan:

- **Estable** — la estructura está consolidada y cubierta por una barrera (gate) en CI.
  Aún puede incorporar funciones; no se rediseñará por debajo de ti dentro de 0.x, y
  cualquier cambio que pudiera romper tu código se anunciará en el registro de cambios.
- **Beta** — funciona y se utiliza en producción, y se sabe que algo en ello es imperfecto
  o áspero: un límite que se puede alcanzar, un caso extremo incómodo, una decisión de diseño
  aún no tomada. La parte áspera se detalla en las notas, porque "beta" por sí solo no te dice
  nada con lo que puedas planificar.
- **Experimental** — se publica para que pueda usarse y reportarse. Es de esperar toparse
  con partes que nadie ha probado todavía.

| Subsistema | Clasificación | En qué se basa la clasificación |
|---|---|---|
| API REST + SDK generado | Estable | Las rutas, los nombres de consulta, las cabeceras y las cookies tienen una línea base (`contracts/surfaces/http.txt` y `wire.txt`; una eliminación hace fallar la CI; consulta [Las barreras (gates) que sostienen esto](/docs/compatibility-gates/)); `client-sdk-e2e` ejecuta registro → inicio de sesión → lecturas con alcance de RLS → refresco → almacenamiento → tiempo real de extremo a extremo |
| Autenticación — correo/contraseña, OAuth, OIDC, magic link, código de un solo uso | Estable | Se incluyen doce proveedores de OAuth. El esquema de autenticación es un contrato versionado, estampado y verificado en el arranque |
| Autenticación — MFA (TOTP) | Beta | El registro, la verificación y la recuperación funcionan y están probados. La rotación de claves está implementada para la clave de cifrado, y un administrador restablece el factor de un usuario bloqueado desde las acciones de usuario de Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Seguridad a nivel de fila (RLS) | Estable | La pieza angular del producto. `pnpm rls:check` audita una base de datos activa contra quince comprobaciones, y la suite e2e de RLS se ejecuta en cada push |
| Almacenamiento | Estable | Local, S3 y GCS. Denegación por defecto (default-deny) en producción desde 0.17.0, y el scaffold incluye un hook de autorización |
| Tiempo real | **Beta** | Cada frame es una lectura bajo el propio alcance RLS de su suscriptor. Los sockets de un usuario en una lista comparten esa lectura, y una lista filtrada por una columna de la fila (`where owner == me`) solo se consulta cuando una escritura puede alcanzarla: 5.000 usuarios viendo cada uno sus propias filas cuestan **una** lectura por escritura, ~305 ms en entregarse (medido en `tooling/scripts/bench-realtime-fanout.mts`). El límite es una lista que solo RLS restringe: una lectura por usuario distinto por escritura, por lo que 5.000 usuarios en la misma lista sin filtrar son 5.000 lecturas y ~2,6 s para que termine el fan-out. Correcto a cualquier escala; filtra por la columna que lee la política para mantenerte en una sola lectura. Una lista cuya lectura falla se vuelve a leer hasta que responde, y las listas, los canales y la presencia se recuperan solos tras un reinicio de la base de datos o de un servidor |
| Búsqueda vectorial (pgvector) | Beta | Cada columna vectorial obtiene un índice HNSW para distancia de coseno por defecto, configurable por columna mediante `col.vector({ dimensions, index })` (método, distancias, parámetros de compilación) o desactivable, lo que deja un escaneo exacto. pgvector no puede indexar una columna de más de 2.000 dimensiones, por lo que esas quedan sin indexar y realizan escaneo |
| Sincronización offline | Beta | Las escrituras en cola llevan claves de idempotencia que el servidor respeta, y esperan durante interrupciones, recargas y un inicio de sesión caducado. Las pruebas del cliente ejecutan secuencias aleatorias de pestañas, interrupciones y cambios de cuenta contra un modelo en el que ninguna escritura puede perderse, duplicarse ni enviarse como otra persona. En los conflictos, el último en escribir gana (last-write-wins) por campo, salvo que la aplicación pase `onConflict` |
| Historial de entidades | Estable | Basado en snapshots, protegido por su propia suite. Quien llama ve las entradas de la fila almacenada ahora, no las de una fila anterior con la misma clave |
| Funciones y tareas cron | Estable | El punto de entrada portable (`@corabase/server/functions`) es un contrato versionado con su propia sección de superficie de API |
| Servidor MCP + habilidades de agente | Beta | `@corabase/mcp` se ejecuta sobre stdio: cincuenta y tres herramientas, autenticación bearer por proyecto, las herramientas destructivas rechazan destinos no locales salvo activación explícita. Desde la versión 0.21 el servidor también puede montar un endpoint remoto `/mcp` — OAuth 2.1, diecisiete herramientas de datos (las cuatro para aplicaciones guardadas son experimentales), cada llamada bajo el propio RLS del usuario que inició sesión — desactivado a menos que `CORABASE_MCP_ENABLED=true`, y solo para Postgres |
| Studio (SQL, esquema, RLS, explorador de API) | Beta | Utilizado a diario contra proyectos reales. La ramificación (branching) está presente en el paquete OSS y deliberadamente no está expuesta en Corabase Cloud, porque mover un despliegue en ejecución a una rama todavía no tiene un flujo definido |
| CMS + panel de administración | Beta | Completo para CRUD, relaciones, campos de almacenamiento y roles. **La tabla de datos no tiene semántica de grid** — sin `role`, sin `aria-rowindex`, `tabIndex` eliminado — por lo que los usuarios de teclado y lectores de pantalla no pueden operar la vista principal. Sin borradores, sin contenido por configuración regional (per-locale), sin texto enriquecido en bloques |
| Base de datos de desarrollo administrada por PGlite | Beta | `cora dev` sin configuración y sin Docker. Una sesión a la vez, por lo que las peticiones se serializan y la concurrencia no se puede reproducir contra ella; los comandos respaldados por Atlas (`db push`, `generate`, `migrate`) planifican contra un segundo PGlite desechable iniciado para el comando; `db branch` no funciona allí y lo advierte |
| Chart de Helm | Beta | Renderiza la topología de procesos divididos y se publica en el registro OCI en cada versión. El valor predeterminado sigue siendo un único contenedor |
| `@corabase/firebase` | Experimental | Firestore como fuente que el panel de administración lee directamente, junto a las tablas del backend: `defineFirestoreCollection` en `frontend/src/cms`, pasado como `externalCollections`. Sin RLS, sin superficie SQL; el conjunto de características de Postgres no se traslada. El controlador de Firestore ignora los grupos de filtros `or(...)`/`and(...)`, por lo que una consulta que use uno lee cada fila que sus filtros simples permitan |
| Corabase Cloud | **Beta** | En producción, ejecutando tenants reales, acceso habilitado por lotes. No es de autoservicio |

Dos entradas anteriores son el coste honesto de publicar esta tabla: el fan-out en
tiempo real para listas restringidas únicamente por RLS y la accesibilidad de la
tabla de datos son limitaciones abiertas, no elementos de la hoja de ruta, y ambas
se enumeran en lugar de dejarse para que el lector las descubra por su cuenta.

Esta tabla es lo que existe actualmente. Lo que aún no está se encuentra en la
[hoja de ruta (roadmap)](https://corabase.dev/roadmap), una entrada por cada issue de
GitHub, con el subconjunto requerido para la versión 1.0 marcado.

## La promesa de 0.x

Corabase está en `0.x`. Esta sección está escrita para ser válida en cada lanzamiento
de 0.x en lugar de solo en uno de ellos, de modo que no quede desactualizada en cada
corte de versión. **Los cambios que rompen la compatibilidad (breaking changes) en la
API de TypeScript creada por el autor todavía están permitidos en una versión menor**,
y el registro de cambios es donde se anuncian. Lo que
*no* está permitido que falle en silencio es el conjunto de contratos versionados
a continuación: cada uno está estampado en un artefacto o en una base de datos,
cada uno se comprueba en el arranque o en la ingesta, y cada uno falla **de forma
ruidosa y específica** en lugar de degradarse.

Esa distinción es toda la promesa. Una exportación renombrada te cuesta un error
de compilación y cinco minutos. Un bundle que arranca contra el runtime incorrecto
y sirve datos sutilmente erróneos te cuesta un incidente, y los contratos existen
para que esa segunda categoría no pueda ocurrir en silencio.

Corabase Cloud consume exactamente estos contratos y nada más. Cualquier cosa que
no esté listada aquí es un detalle de implementación del que la plataforma no depende.

### Badges de versión y versiones canary

La documentación se publica desde `main`, por lo que una página puede describir
algo que ninguna versión estable tiene todavía. Un badge *Since* indica la primera
versión estable que lo incluye, y el texto a su lado describe qué hace la versión anterior.

Una canary es una compilación de `main` numerada según la versión hacia la que se
dirige: `0.25.0-canary.g<commit>` es `main` en ese commit, después de 0.24.0 y antes
de 0.25.0, y `cora upgrade --to canary` instala la más reciente. Incluye todo lo
que había llegado a `main` cuando se compiló, por lo que un badge que indique su
versión se aplica a ti, y la nota sobre la versión anterior describe la versión
estable de la que provienes.

## Lo que promete 1.0

A partir de 1.0, la API creada por el autor deja de cambiar en versiones menores. Esta
sección dice qué parte de ella: unos cientos de nombres y formas de red, cerca de lo
que ya usan nuestras propias aplicaciones, los ejemplos, la documentación y las skills
para agentes. Todo lo demás se declara experimental o interno antes de 1.0, para que
nadie construya sobre ello por accidente. Hasta que se publique 1.0, sigue vigente
[la promesa de 0.x](#la-promesa-de-0x) descrita arriba.

### Paquete por paquete

El script de publicación versiona todos los paquetes juntos, así que cada paquete pasa
a ser 1.0.0. El número de versión es compartido; la promesa no.

| Paquete | Promesa de 1.0 |
|---|---|
| `@corabase/server` | **Congelado**: los nombres seleccionados más abajo, en la raíz, `/functions` y `/schema` |
| `@corabase/server-postgres` | **Congelado**: los nombres seleccionados más abajo. `@corabase/server-postgres/supabase`, que ejecuta la migración desde Supabase de la CLI, es **interno** |
| `@corabase/client` | **Congelado**, salvo el SDK del plano de administración (usuarios, claves, copias de seguridad, esquema, cron), que es **experimental** |
| `@corabase/app` (con `/vitePlugin`) | **Congelado**: los nombres seleccionados más abajo |
| `@corabase/cms` | **Congelado**: los nombres seleccionados más abajo |
| `@corabase/ui` | **Congelado**: unos 45 componentes por nombre y props, `cls`, `ErrorBoundary`, `Icon` y los nombres de rol de los tokens en `theme.css` |
| `@corabase/studio` | **Congelado**: `CorabaseStudio` y su configuración |
| `@corabase/rls-check` | **Congelado**: los flags del binario, los códigos de salida y un resultado JSON versionado |
| `@corabase/cli` | **Congelado**: los comandos y flags documentados que se listan más abajo. `cora cloud` es **experimental**. Las exportaciones JavaScript del paquete son **internas** |
| `@corabase/firebase` | **Experimental** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Experimental** |
| `@corabase/mcp` | **Interno** como API de JavaScript; sus herramientas quedan fuera de la promesa |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Interno**: ninguna promesa a nivel de importación. Importa lo que necesites desde los paquetes congelados, que lo reexportan |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` y `/mcp-view` | **Interno**: puntos de entrada que usan nuestra propia imagen de runtime, Studio y las aplicaciones guardadas |

Los tres significados:

- **Congelado**: un nombre o una forma que figura aquí no se elimina, no se renombra
  ni cambia de significado antes de 2.0. Se pueden añadir nombres nuevos en cualquier
  versión menor.
- **Experimental**: publicado y utilizable, y puede cambiar en una versión menor con
  una entrada en el registro de cambios.
- **Interno**: compartido entre nuestros propios paquetes. Cualquier versión puede
  cambiarlo. `@corabase/types`, `common` y `utils` son internos para ti, pero la imagen
  de runtime los sustituye por debajo de cada aplicación desplegada, así que seguimos
  protegiendo sus exportaciones con una barrera (`check:api-surface`): una eliminación
  ahí rompería un bundle desplegado en el arranque.

### Hono y zod forman parte del contrato

`defineFunction` recibe y devuelve una aplicación `Hono<HonoEnv>`, y la raíz reexporta
el `z` de zod. Corabase no envuelve ninguna de las dos bibliotecas: ambas son
**contratos fijados**. La versión principal de Hono y de zod con la que se publique 1.0
forma parte de la promesa de 1.x, y pasar cualquiera de ellas a una nueva versión
principal es una versión principal de Corabase. Las tablas de autenticación de drizzle
son internas.

### Los nombres congelados

**Lo que la columna de lo congelado no nombra queda fuera de la promesa.** La última columna nombra lo que un lector podría tomar por congelado y no lo es. No es una lista completa. Lo que queda fuera funciona y está documentado donde se espera que se use, y puede cambiar en una versión menor, con una entrada en el changelog.

| Superficie | Congelado | Fuera de la promesa |
|---|---|---|
| Esquema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` y sus constructores, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, los hooks de tabla, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Las constantes de marca, los reescritores `LEGACY_*` |
| Funciones (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, los helpers de autenticación `get*`, `has*`, `is*` y `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Los detalles internos de `HonoEnv` |
| Raíz del servidor (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, las factorías de proveedores OAuth, `createCustomAuthAdapter`, los controladores de almacenamiento, `createEmailService`, la API de jobs, los tipos de herramientas MCP | El contrato del driver (se traslada a `@corabase/server/driver`), los helpers de pruebas (se trasladan a `@corabase/server/testing`), el código de bundle, arranque, pod, métricas y sondas |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Los helpers de la CLI, las tablas de autenticación de drizzle, los detalles internos de CDC y de branching |
| HTTP | Rutas de autenticación; rutas de datos (list, query, count, `aggregate`, get con `ETag`, create, update con `If-Match`, delete, bulk, batch, nested, el `refresh` de una vista); rutas de almacenamiento; funciones y RPC; frames de tiempo real; `/health`, `/livez`, JWKS; el envoltorio de error REST y `{data, meta}` | Las rutas así marcadas en [Las rutas HTTP, ruta por ruta](#las-rutas-http-ruta-por-ruta); los frames de socket de Studio; el texto de cualquier `message` |
| Entregas de webhooks | Las cabeceras `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` y `X-Webhook-Signature` (`sha256=` y el HMAC-SHA256 hexadecimal del cuerpo sin procesar); en el cuerpo, `type`, `table`, `record`, `old_record`, `schema` y `timestamp` | Cuántas veces se intenta una entrega, y cuándo |
| SDK de cliente (`@corabase/client`) | `createCorabaseClient` y sus opciones, el CRUD de tablas y el constructor de consultas, `listen` y `observe`, el núcleo de autenticación (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la sesión), el almacenamiento, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configuración offline y el `database.types.ts` generado | El plano de administración (usuarios, claves, copias de seguridad, esquema, cron), los helpers de Apple JS, `@corabase/codegen` y los [miembros marcados así en los tipos](#miembros-fuera-de-la-promesa) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` y sus tipos de opciones, los hooks de filas (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, los componentes de formulario y detalle de registro, las acciones integradas, un único mecanismo de slots, un único `FieldProps`, `CorabasePlugin`, las cinco funciones del plugin de Vite | Los objetos de contexto (usa los hooks `use*`), `cms-types` como paquete, `forms`, `app/debug`, las aplicaciones guardadas |
| Kit de UI (`@corabase/ui`) | Unos 45 componentes (nombres y props), `cls`, `ErrorBoundary`, `iconSize`, los nombres de rol de los tokens | Las clases generadas, los mixins, los iconos por nombre, los gráficos, los detalles internos de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` y sus flags documentados | Cualquier otro comando, documentado o no: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` y los demás |
| Configuración y entorno | Las claves de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), las rutas fijas del proyecto, las variables de entorno públicas, todas las que describe la documentación (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` con `S3_*` y `GCS_*`, `SMTP_*` y otras; la lista es `tooling/scripts/env-registry.mjs`), el esquema `cora`, los roles `cora_user`, `cora_admin` y `cora_admin_request`, las cabeceras `x-corabase-*` | Las variables internas de esa lista: la fontanería `CORABASE_*` no documentada |

#### Miembros fuera de la promesa

Un objeto que tienes en la mano puede tener un miembro que está ahí para nuestros propios
paquetes. Esos llevan la etiqueta `@outsidePromise` en los tipos, y cualquier versión puede
cambiarlos:

<!-- outsidePromise -->
- `auth.handleUnauthorized`: la respuesta del propio cliente a un 401. Pon la tuya con
  `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken`: entre el panel de administración y la plataforma que lo
  aloja.
- `auth.stopAutoRefresh`: parte de `client.close()`. Para no tener ninguna actualización
  programada del token, crea el cliente con `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient`: la clase que hay detrás de `client.ws`. Lo que se promete de
  `client.ws` es el tipo `CorabaseWebSocket`: `state`, `onStateChange`, `on`, `disconnect` y
  `authenticate`.
- `AuthRepository`: lo que un driver de base de datos implementa para las rutas de
  autenticación. Un hook de autenticación que recibe uno puede contar con los miembros que
  nombra `AuthHookRepository`: buscar, crear y cambiar una cuenta, sus roles, y cerrar sus
  sesiones.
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
  `DataDriver.checksRowPreconditions`: entre el servidor y su driver. Una función o un hook
  que recibe un driver puede contar con `fetchCollection`, `fetchOne`, `save` y `admin`.
  Para contar, cambiar o eliminar filas de otro modo, un hook tiene `context.data`, una
  función tiene `getSql(c)`, y ambos tienen `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`, `QueuedMutation.parts`,
  `QueuedMutation.rollback`, `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`, `PendingMutation.rollback`,
  `PendingMutation.schemaVersion`, `PendingMutation.sent`, `PendingMutation.unservedSince`,
  `MutationRollback`: cómo reproduce una escritura la cola offline. Un `OfflineStore` tuyo
  guarda cada entrada entera y la devuelve tal como estaba.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`, `DatabaseAdapter.finalizeSecurityPosture`,
  `DatabaseAdapter.getAdmin`, `DatabaseAdapter.holdProvisioningLock`,
  `DatabaseAdapter.initializeAuth`, `DatabaseAdapter.initializeDriver`,
  `DatabaseAdapter.initializeHistory`, `DatabaseAdapter.initializeRealtime`,
  `DatabaseAdapter.initializeWebsockets`, `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection`: entre el servidor y su driver. Lo que devuelve
  `createPostgresAdapter()` va entero en la opción `database`, y puedes llamar a su
  `ensureTableSchema` antes de abrir el driver tú mismo.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`, `DatabaseAdmin.probe`,
  `DatabaseAdmin.runSqlScript`, `DatabaseAdmin.sampleHealth`,
  `DatabaseAdmin.syncCompatibilitySchema`: lo que el servidor y Studio le piden a la base de
  datos. En `driver.admin` puedes contar con `executeSql`, `createBranch`, `listBranches`,
  `getBranchInfo`, `diffBranch`, `mergeBranch` y `deleteBranch`.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider`: cómo se abre un driver y
  cómo sirve el tiempo real. Un transporte de tiempo real propio es un `ChannelBus`.
- `ApiKeyStore`, `CronStore`: las tablas propias del servidor con las claves de API y las
  ejecuciones de cron. Para gestionarlas, usa el cliente y la CLI.
- `HistoryService`: lo que un driver implementa para el historial de filas, y lo que es
  `backend.history.historyService`. Para activar el historial, usa la opción `history`.
- `base64Of`, `bytesOf`, `BYTES_TAKEN`: cómo leen y escriben un `bytea` el servidor y
  su driver, exportados por `@corabase/server`. En tu propio código,
  `Buffer.from(value, "base64")` y `buffer.toString("base64")` hacen lo mismo.
- `NavigationViewInternal`, `NavigationViewRowInternal`, `NavigationViewCollectionInternal`,
  `NavigationViewRowCustomInternal`: cómo lee el panel de administración sus propias
  direcciones. Para abrir una fila desde tu código, usa `useSidePanel()`.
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
  `PostgresDriverInternals.withholdUnprotectedTables`: lo que el driver de
  Postgres guarda para su propio arranque. `db`, `readDb`, `realtimeService`, `driver` y
  `poolManager`, que `openPostgresDriver()` te da junto a ellos, están dentro de la promesa.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions`:
  cómo trabajan entre sí las partes del driver de Postgres.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence`: entre las
  rutas del servidor y su driver.
- `RowTableCellProps.notice`: entre las celdas de la propia tabla del panel.
<!-- /outsidePromise -->

Si implementas uno de estos tipos, un driver o un almacén, cualquier versión menor puede añadir
un miembro que tendrás que escribir.

#### Tipos que implementas tú

Estos están dentro de la promesa, y es tu código el que los implementa. Hasta la 2.0, un miembro
que añadamos a uno de ellos, o a lo que devuelven sus métodos, es opcional, así que lo que
escribiste sigue compilando:

<!-- implemented -->
- `AuthAdapter`, para [tu propio inicio de sesión](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, el `userManagement` de un `AuthAdapter`
- `StorageController`, para [un almacén de archivos propio](/docs/backend/storage/)
- `EmailService`, el `email` de un sustituto de `corabase` en tus tests
- `RateLimitStore`, el `store` de la opción `rateLimit`
- `ChannelBus`, para [un transporte de tiempo real](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, para [la base de datos offline](/docs/sdk/offline/)
- `AuthStorage`, donde el cliente guarda la sesión
<!-- /implemented -->

#### Las rutas HTTP, ruta por ruta

Una ruta que termina en `/*` vale por sí misma y por todo lo que hay debajo, y decide la más larga que encaje. Cada ruta que registra el servidor cae bajo una de estas, y un test contrasta la tabla con `contracts/surfaces/http.txt`.

| Ruta | En 1.0 | Por qué queda fuera |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Congelado | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Congelado | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | Fuera | Claves de API personales, y el historial de filas con su reversión: sus campos aún se escriben en snake_case |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | Fuera | Las llama la plataforma de alojamiento |
| `/api/admin/*` | Fuera | Las rutas propias del panel de administración y de Studio |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | Fuera | Donde estaban estas rutas de administración antes de pasar a `/api/admin` |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | Fuera | Describen el proyecto a herramientas y personas. Las rutas del documento OpenAPI están congeladas donde esta tabla lo dice; la forma del documento, no |
| `/api/push/*` | Fuera | Aún sin decidir |
| `/metrics/*` | Fuera | Los nombres y etiquetas de las métricas siguen a lo que se mide |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | Fuera | Siguen el Model Context Protocol y su estándar de inicio de sesión |

#### Congelado tal como responde hoy

Algunas respuestas congeladas difieren entre sí. Se quedan como están:

- Una creación responde 201. Las escrituras bulk y batch responden 200, porque una sola puede crear, actualizar y omitir filas.
- Eliminar una fila responde 204. Eliminar un archivo, una sesión o varias filas responde 200 con un cuerpo. Fíate del estado: el texto de `message` no se promete.
- `PUT` en una ruta de datos funciona como `PATCH` y responde con la cabecera `Deprecation: true`. Se mantiene hasta 2.0.
- El inicio de sesión de dispositivos responde `authorization_pending`, `slow_down` y los demás códigos de la RFC 8628 en minúsculas, como los escribe el estándar.
- Los frames de socket son para el SDK. Algunos aún dicen `COLLECTION`, y un error sobre un campo o un valor, también por HTTP, nombra la tabla en `details.collection`.

Antes de 1.0, cada barrel se reduce a estos nombres y cada superficie congelada recibe una línea base aplicada, de modo que una eliminación hace fallar la CI (consulta [Las barreras (gates) que sostienen esto](/docs/compatibility-gates/)).

### Obsolescencia: dos versiones para cada eliminación

Un nombre congelado solo desaparece tras declararse obsoleto. Ocurre en tres pasos:

1. **Llega el nombre nuevo y el antiguo se queda, como alias.** Ambos hacen lo mismo. La declaración antigua lleva la etiqueta `@deprecated` y nombra el reemplazo, de modo que tu editor la tacha, y el changelog la lista en Deprecated.
2. **El alias avisa una vez.** El primer uso en un proceso registra una advertencia que nombra el reemplazo. Un tipo no tiene uso que registrar, así que ahí la marca del editor es la única señal.
3. **El alias se va, como pronto en la siguiente versión menor antes de 1.0, y en 2.0 para todo lo congelado.** Un nombre nunca se declara obsoleto y se elimina en la misma versión. Lo que siga obsoleto cuando se publique 1.0 se queda hasta 2.0.

Lo que un nombre *significa* tampoco cambia: un comportamiento nuevo recibe un nombre nuevo. Para lo que queda fuera de la promesa, los mismos pasos son la costumbre y no la promesa.

### Nombres de antes del cambio de nombre

Corabase se llamó Rebase hasta 0.39. Corabase ya no escribe los nombres antiguos, y
lee cada uno de los siguientes durante toda la 1.x, registrando una advertencia una
vez por proceso. Se eliminan en 2.0:

- las variables de entorno `REBASE_*`, leídas como sus nombres `CORABASE_*`
- un archivo de proyecto `rebase.json`, leído como `corabase.json`
- el binario `rebase`, que ejecuta `cora`
- la clave `"rebase"` en `corabase.json`, leída como `"corabase"`
- los nombres de herramientas MCP `rebase_*`, respondidos como sus nombres `corabase_*`
- las cabeceras de petición `x-rebase-*`, leídas junto a `x-corabase-*`
- las referencias de archivo `rebase-storage:`, que se quedan en las filas que las
  contienen y siempre se resuelven

Los alias de código `Rebase*` (`RebaseClient`, el singleton `rebase` y el resto) se
han eliminado: importa los nombres `Corabase*`. El CHANGELOG lista cada uno con su
reemplazo.
Los nombres que una base de datos ya contiene (el esquema de compatibilidad `rebase`,
los sellos en filas existentes, los nombres derivados) nunca se renombran: consulta el
[contrato 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### Decididos tal como están

La auditoría de la API encontró formas que ninguna decisión cambia. Cada una queda
congelada tal como está en 1.0, o fuera de la promesa donde la tabla anterior lo indica:

| Hallazgo | En 1.0 |
|---|---|
| `count`, `aggregate`, `query` y `bulk` comparten el espacio `/:slug/:id`, así que una fila cuya clave de texto sea una de esas palabras no puede leerse por id | Congelado tal como está |
| Los ids de proveedores OAuth se montan en `/auth/<id>` sin comprobación de nombres reservados | Congelado tal como está |
| Un canal realtime (broadcast, presencia, historial retenido) está abierto a todo cliente que pueda nombrarlo | Congelado como comportamiento por defecto. Las reglas sobre quién puede unirse pueden añadirse en 1.x, para los proyectos que las pidan |
| Tres puertas de SQL, donde `corabase.sql` omite RLS con el nombre más simple y `sqlAsAdmin` y `getSql(c)` se ejecutan bajo RLS | Congelado tal como está |
| Siete opciones planas `storage*` junto a las anidadas `jobs`, `push`, `mcp` y `history` en `CorabaseBackendOptions` | Congelado tal como está |
| `setDefaultBackend`, `configureJwt` y `configureAccess` en la raíz del servidor | Fuera de la promesa |
| `_setCorabaseMock` en la raíz del servidor | Fuera de la promesa: un helper de pruebas que se traslada a `@corabase/server/testing` |
| Tipos de opciones que nada exporta (`RenditionCacheConfig` y otros) | Congelado tal como está |
| `CorabaseApiError` como interfaz y como clase a la vez | Congelado tal como está |
| La opción `tables`, que en un sitio significa tablas creadas por el autor y en otro tablas compiladas | Congelado tal como está |
| `@corabase/server/esm-resolve-cache` como punto de entrada | Fuera de la promesa |
| `signInWithLinkedin` junto a `signInWithGitHub` | Congelado tal como está |
| `cron.toggleJob(id, enabled)` | Fuera de la promesa (plano de administración) |
| El cliente adivinando los slugs cuando no recibe `tables` | Congelado tal como está |
| `sort` en `customizeTable` junto a `orderBy` en `CollectionPanel` | Congelado tal como está |
| `FormContext.formex`, que entrega a un campo personalizado el controlador de `@corabase/forms` | Congelado tal como está |
| `any` en los tipos publicados | Congelado tal como está |
| `--json` en una tubería, siguiendo tres reglas | Una sola regla: JSON con `--json` o `CORABASE_JSON=1`, nunca porque stdout sea una tubería |
| Comandos con dos grafías (`auth reset-password` y `users reset-password`, `cron` y `cloud cron`) | Congelado tal como está |
| `ALLOW_REGISTRATION` junto a `DISABLE_SELF_REGISTRATION` | Congelados como dos controles: `ALLOW_REGISTRATION=false` sigue admitiendo al primer usuario (la ventana de arranque), `DISABLE_SELF_REGISTRATION=true` no |
| Los flags, códigos de salida y resultado JSON de `rls-check`; los componentes y props del kit de UI; los nombres de rol de los tokens en `theme.css` | Congelado, todavía sin barrera |

## Los contratos versionados

Los valores a continuación se leen desde el código fuente; considera las referencias
de archivo como la verdad y esta tabla como el mapa.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Contrato | Declarado en | Verificado en | Dirección de compatibilidad |
|---|---|---|---|---|
| 1 | Rango de `corabase` en `corabase.json` | el proyecto del usuario | solo la admisión de despliegues de Corabase Cloud: ni la CLI ni un runtime autoalojado evalúan el rango | el proyecto declara qué runtimes acepta |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **compatible hacia atrás** donde la estructura lo permite — el formato 3 rechaza los formatos 1 y 2 |
| 3 | `RUNTIME_CONTRACT_VERSION` | el mismo archivo | el mismo archivo | **se mantiene en 1** — el runtime se adapta a cada bundle compilado para 1; solo se rechaza un bundle anterior a 0.40 |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | en el arranque, contra `cora.schema_meta` | **solo hacia adelante** — un runtime nuevo migra bases de datos antiguas |
| 5 | `manifest.schemaVersion` | emitido por `cora build` | enviado por el SDK como `x-corabase-schema` cuando está configurado | informativo — identifica contra qué esquema se compiló un cliente |
| 6 | Identificadores derivados de base de datos | `contracts/derived-names.txt` | `pnpm check:derived-names` | **congelado** — un nombre emitido por una versión nunca se vuelve a derivar |

Cómo se comporta cada uno, y cuándo se incrementa, está en
[Contratos versionados](/docs/compatibility-contracts/).

## Lo que *no* está congelado

Dicho con total claridad, para que nadie infiera una promesa que nunca se hizo:

- Antes de 1.0, la API de TypeScript del autor — `defineTable` y `customizeTable`, opciones de
  `initializeCorabaseBackend`, propiedades del admin, nombres de métodos del SDK. La versión
  0.31 reemplazó las colecciones por tablas en una versión menor, con un codemod que demuestra
  que el SQL generado no sufre cambios. Los cambios que rompen la compatibilidad se introducen
  en versiones menores y se anuncian en el registro de cambios. A partir de 1.0, los nombres de
  [Lo que promete 1.0](#lo-que-promete-10) quedan congelados.
- `@corabase/studio` más allá de `CorabaseStudio` y su configuración, `@corabase/mcp`,
  `@corabase/inference`, `@corabase/plugin-*` — estos avanzan más rápido y tienen la menor
  cantidad de consumidores.
- Cualquier cosa bajo el `src/` de un paquete que no esté reexportada desde su archivo barrel.
  `packages/client/src/index.ts` incluye una nota que explica que su lista de exportaciones
  está seleccionada cuidadosamente de modo que una exportación interna no pueda volverse
  pública por accidente.
- El esquema de base de datos de *tus* tablas. Eso es tuyo; Corabase solo es propietario del
  esquema `cora`, con `rebase` a su lado cuando una base de datos se ha mudado desde ese
  nombre (0.40) —el esquema de compatibilidad con los nombres antiguos— y, en una base de
  datos aprovisionada antes de 0.13, del antiguo esquema `auth` hasta que el arranque lo retire.

## Relacionado

- [Contratos versionados](/docs/compatibility-contracts/) — los seis contratos uno por uno, y cuándo se incrementa cada uno
- [Barreras de compatibilidad](/docs/compatibility-gates/) — los tests que sostienen esta página, y cómo modificar un contrato
- [Actualización](/docs/upgrading/) — qué se rompió realmente, versión por versión
- [Registro de cambios](/docs/changelog/) — cada cambio, incluidos aquellos que no rompieron nada
- [Runtime y bundles](/docs/architecture/runtime-and-bundles/) — contrato 3 — el formato de bundle contra el que ya está compilado un proyecto desplegado
