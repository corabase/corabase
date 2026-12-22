---
sourceHash: 67fea7de3bf572c0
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
| API REST + SDK generado | Estable | Las rutas, los nombres de consulta, las cabeceras y las cookies tienen una línea base (`contracts/surfaces/http.txt` y `wire.txt`; una eliminación hace fallar la CI; consulta [Las barreras (gates) que sostienen esto](#las-barreras-gates-que-sostienen-esto)); `client-sdk-e2e` ejecuta registro → inicio de sesión → lecturas con alcance de RLS → refresco → almacenamiento → tiempo real de extremo a extremo |
| Autenticación — correo/contraseña, OAuth, OIDC, magic link, código de un solo uso | Estable | Se incluyen doce proveedores de OAuth. El esquema de autenticación es un contrato versionado, estampado y verificado en el arranque |
| Autenticación — MFA (TOTP) | Beta | El registro, la verificación y la recuperación funcionan y están probados. La rotación de claves está implementada para la clave de cifrado, y un administrador restablece el factor de un usuario bloqueado desde las acciones de usuario de Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Seguridad a nivel de fila (RLS) | Estable | La pieza angular del producto. `pnpm rls:check` audita una base de datos activa contra quince comprobaciones, y la suite e2e de RLS se ejecuta en cada push |
| Almacenamiento | Estable | Local, S3 y GCS. Denegación por defecto (default-deny) en producción desde 0.17.0, y el scaffold incluye un hook de autorización |
| Tiempo real | **Beta** | Cada frame es una lectura bajo el propio alcance RLS de su suscriptor. Los sockets de un usuario en una lista comparten esa lectura, y una lista filtrada por una columna de la fila (`where owner == me`) solo se consulta cuando una escritura puede alcanzarla: 5.000 usuarios viendo cada uno sus propias filas cuestan **una** lectura por escritura, ~305 ms en entregarse (medido en `tooling/scripts/bench-realtime-fanout.mts`). El límite es una lista que solo RLS restringe: una lectura por usuario distinto por escritura, por lo que 5.000 usuarios en la misma lista sin filtrar son 5.000 lecturas y ~2,6 s para que termine el fan-out. Correcto a cualquier escala; filtra por la columna que lee la política para mantenerte en una sola lectura |
| Búsqueda vectorial (pgvector) | Beta | Cada columna vectorial obtiene un índice HNSW para distancia de coseno por defecto, configurable por columna mediante `col.vector({ dimensions, index })` (método, distancias, parámetros de compilación) o desactivable, lo que deja un escaneo exacto. pgvector no puede indexar una columna de más de 2.000 dimensiones, por lo que esas quedan sin indexar y realizan escaneo |
| Sincronización offline | Beta | Las mutaciones llevan claves de idempotencia que el servidor respeta, y los defectos de pérdida de datos encontrados en la auditoría de julio están corregidos. El modelo de conflicto es el último en escribir gana (last-write-wins) sin fusión por campo |
| Historial de entidades | Estable | Basado en snapshots, protegido por su propia suite |
| Funciones y tareas cron | Estable | El punto de entrada portable (`@corabase/server/functions`) es un contrato versionado con su propia sección de superficie de API |
| Servidor MCP + habilidades de agente | Beta | `@corabase/mcp` se ejecuta sobre stdio: cincuenta y tres herramientas, autenticación bearer por proyecto, las herramientas destructivas rechazan destinos no locales salvo activación explícita. Desde la versión 0.21 el servidor también puede montar un endpoint remoto `/mcp` — OAuth 2.1, diecisiete herramientas de datos (las cuatro para aplicaciones guardadas son experimentales), cada llamada bajo el propio RLS del usuario que inició sesión — desactivado a menos que `CORABASE_MCP_ENABLED=true`, y solo para Postgres |
| Studio (SQL, esquema, RLS, explorador de API) | Beta | Utilizado a diario contra proyectos reales. La ramificación (branching) está presente en el paquete OSS y deliberadamente no está expuesta en Corabase Cloud, porque mover un despliegue en ejecución a una rama todavía no tiene un flujo definido |
| CMS + panel de administración | Beta | Completo para CRUD, relaciones, campos de almacenamiento y roles. **La tabla de datos no tiene semántica de grid** — sin `role`, sin `aria-rowindex`, `tabIndex` eliminado — por lo que los usuarios de teclado y lectores de pantalla no pueden operar la vista principal. Sin borradores, sin contenido por configuración regional (per-locale), sin texto enriquecido en bloques |
| Base de datos de desarrollo administrada por PGlite | Beta | `cora dev` sin configuración y sin Docker. Una sesión a la vez, por lo que las peticiones se serializan y la concurrencia no se puede reproducir contra ella; los comandos respaldados por Atlas (`db push`, `generate`, `migrate`) planifican contra un segundo PGlite desechable iniciado para el comando; `db branch` no funciona allí y lo advierte |
| Chart de Helm | Beta | Renderiza la topología de procesos divididos y se publica en el registro OCI en cada versión. El valor predeterminado sigue siendo un único contenedor |
| `@corabase/firebase` | Experimental | Firestore como fuente que el panel de administración lee directamente, junto a las tablas del backend: `defineFirestoreCollection` en `frontend/src/cms`, pasado como `externalCollections`. Sin RLS, sin superficie SQL; el conjunto de características de Postgres no se traslada. El controlador de Firestore ignora los grupos de filtros `or(...)`/`and(...)`, por lo que una consulta que use uno lee cada fila que sus filtros simples permitan |
| Corabase Cloud | **Beta privada** | En producción, ejecutando tenants reales, acceso habilitado por lotes. No es de autoservicio |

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

| Superficie | Congelado | Fuera de la promesa |
|---|---|---|
| Esquema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` y sus constructores, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, los hooks de tabla, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Las constantes de marca, los reescritores `LEGACY_*` |
| Funciones (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, los helpers de autenticación `get*`, `has*`, `is*` y `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Los detalles internos de `HonoEnv` |
| Raíz del servidor (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, las factorías de proveedores OAuth, `createCustomAuthAdapter`, los controladores de almacenamiento, `createEmailService`, la API de jobs, los tipos de herramientas MCP | El contrato del driver (se traslada a `@corabase/server/driver`), los helpers de pruebas (se trasladan a `@corabase/server/testing`), el código de bundle, arranque, pod, métricas y sondas |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Los helpers de la CLI, las tablas de autenticación de drizzle, los detalles internos de CDC y de branching |
| HTTP | Rutas de autenticación; rutas de datos (list, query, count, get con `ETag`, create, update con `If-Match`, delete, bulk, batch, nested); rutas de almacenamiento; funciones y RPC; frames de tiempo real; `/health`, `/livez`, JWKS; el envoltorio de error REST y `{data, meta}` | `/api/admin/*`, los frames de socket de Studio |
| SDK de cliente (`@corabase/client`) | `createCorabaseClient` y sus opciones, el CRUD de tablas y el constructor de consultas, `listen` y `observe`, el núcleo de autenticación (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la sesión), el almacenamiento, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configuración offline y el `database.types.ts` generado | El plano de administración (usuarios, claves, copias de seguridad, esquema, cron), los helpers de Apple JS, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` y sus tipos de opciones, los hooks de filas (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, los componentes de formulario y detalle de registro, las acciones integradas, un único mecanismo de slots, un único `FieldProps`, `CorabasePlugin`, las cinco funciones del plugin de Vite | Los objetos de contexto (usa los hooks `use*`), `cms-types` como paquete, `forms`, `app/debug`, las aplicaciones guardadas |
| Kit de UI (`@corabase/ui`) | Unos 45 componentes (nombres y props), `cls`, `ErrorBoundary`, `Icon`, los nombres de rol de los tokens | Las clases generadas, los mixins, los iconos por nombre, los gráficos, los detalles internos de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` y sus flags documentados | `cora cloud`; los comandos de datos, usuarios, logs y consola; `eject`; `db branch` |
| Configuración y entorno | Las claves de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), las rutas fijas del proyecto, las variables de entorno públicas, todas las que describe la documentación (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` con `S3_*` y `GCS_*`, `SMTP_*` y otras; la lista es `tooling/scripts/env-registry.mjs`), el esquema `cora`, los roles `cora_user`, `cora_admin` y `cora_admin_request`, las cabeceras `x-corabase-*` | Las variables internas de esa lista: la fontanería `CORABASE_*` no documentada |

Antes de 1.0, cada barrel se reduce a estos nombres y cada superficie congelada recibe
una línea base aplicada, de modo que una eliminación hace fallar la CI (consulta
[Las barreras (gates) que sostienen esto](#las-barreras-gates-que-sostienen-esto)).

### Obsolescencia: dos versiones para cada eliminación

Un nombre público renombrado o movido conserva su grafía antigua durante al menos una
versión menor, como una declaración etiquetada con `@deprecated` que indica el
reemplazo, de modo que tu editor la tacha. Una función obsoleta además registra una
advertencia una vez por proceso. La eliminación llega en una versión posterior, nunca
en la que declara la obsolescencia. Todo lo que siga obsoleto cuando se publique 1.0
se mantiene hasta 2.0.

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
contrato 6 más abajo.

### Decididos tal como están

La auditoría de la API encontró formas que ninguna decisión cambia. Cada una queda
congelada tal como está en 1.0, o fuera de la promesa donde la tabla anterior lo indica:

| Hallazgo | En 1.0 |
|---|---|
| `count`, `aggregate`, `query` y `bulk` comparten el espacio `/:slug/:id`, así que una fila cuya clave de texto sea una de esas palabras no puede leerse por id | Congelado tal como está |
| Los ids de proveedores OAuth se montan en `/auth/<id>` sin comprobación de nombres reservados | Congelado tal como está |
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

### 1 — `corabase` en `corabase.json`

Un rango semver, leído como `engines` en un `package.json`: qué versiones del runtime
acepta este proyecto. Llamado `corabase` en lugar de `runtime` deliberadamente, porque
`runtime` ya significa *quién es el dueño del proceso* (`managed` | `custom`) en una aplicación. Un
manifiesto escrito antes del cambio de nombre a Corabase dice `rebase`, y se sigue leyendo.

### 2 — `BUNDLE_FORMAT_VERSION` (actualmente 3)

La disposición en disco de un bundle compilado. Un runtime rechaza un bundle cuyo formato
sea más nuevo que el suyo, y lee uno más antiguo donde la estructura lo permita, que es
lo que permite al nivel administrado mover a un tenant a una imagen nueva sin que nadie
tenga que recompilar su proyecto.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` un único directorio,
  `entry.admin` para un panel de administración empaquetado.
- **2** — `kind: "backend" | "static"`, `entry.static` una lista, `entry.admin`
  eliminado.
- **3** (0.31) — el esquema es `entry.tables`, el `backend/schema` compilado,
  junto a `entry.resources`, `entry.storage` y `entry.hooks`; `entry.config`,
  `entry.collections` y `entry.usersCollection` han desaparecido. **Los formatos 1 y 2
  son rechazados, no actualizados**: contienen `config/collections`, que un runtime
  que lee `backend/schema` no tiene cómo interpretar, y arrancar uno inspeccionaría
  la base de datos y serviría una API diferente. El rechazo indica
  `cora migrate collections-to-tables`; migra el código fuente y recompila. Esta
  fue la única ruptura de compatibilidad hacia atrás, adoptada junto con el incremento
  del contrato de runtime que se describe a continuación.

**Increméntalo cuando** la disposición cambie de tal manera que un runtime más antiguo
malinterprete un bundle más nuevo. El incremento es lo que convierte un "arranca y no sirve nada"
en una negativa a iniciar.

### 3 — `RUNTIME_CONTRACT_VERSION` (actualmente 1)

La versión principal (major) del contrato bundle↔runtime. Distinta de la versión del
paquete `@corabase/server`, que puede lanzar cualquier cantidad de versiones menores y
parches mientras esta permanece fija.

**Se mantiene en 1 y nunca se incrementa.** El contrato 1 es la promesa de que cada
imagen de runtime ejecuta cada bundle ya desplegado en ella. Cuando un cambio del
framework rompería un bundle antiguo en una imagen más nueva, la imagen se adapta al
bundle que carga (lee las versiones propias del bundle y se comporta en consecuencia);
nunca rechaza ni deja en un bucle de fallos un bundle compilado para el contrato 1. Un
cambio que un bundle antiguo no pueda soportar se rediseña hasta que pueda, o recurre a
`BUNDLE_FORMAT_VERSION` si es un cambio de disposición, nunca a este número.

Su historia explica los dos números que un runtime todavía reconoce. La 0.31 pasó al
contrato 2 con el formato de bundle 3, cuando cambió el modelo de esquema y el bundle
de cada tenant se recompiló a partir del código fuente migrado. La 0.40.0 llamó 3 al
primer contrato de Corabase, cuando el lado de la base de datos pasó a `cora`. La
0.41.0 volvió a empezar la numeración de Corabase en 1 para ese mismo contrato, así
que un bundle que dice 3 se lee como 1. Un bundle del contrato 2 se compiló antes de
0.40, contra un lado de base de datos que todavía se llamaba `rebase`, y es el único
bundle rechazado: el mensaje indica a su propietario que lo vuelva a construir con
`cora build`.

### 4 — `AUTH_SCHEMA_VERSION` (actualmente 2)

Estampado en `cora.schema_meta` y comparado en el arranque. Un runtime **se niega
a iniciar** contra una base de datos migrada por una versión más nueva del framework,
en lugar de operar sobre una estructura que no comprende; durante un despliegue
progresivo (rolling deploy), esa es la diferencia entre que la mitad de la flota
devuelva errores y que la mitad de la flota se corrompa.

La migración hacia adelante es automática: `ensureAuthTablesExist` actualiza una base
de datos más antigua. Ten en cuenta que este bloque de migración está deliberadamente
envuelto en `try/catch` y registra logs en lugar de lanzar excepciones —un arranque
renqueante es mejor que un bucle de reinicios (crash loop)—, por lo que **"arrancó"
no demuestra nada**. Cada aserción en la suite de actualización lee el catálogo o
los datos en su lugar.

**Increméntalo cuando** una migración no deba ser omitida por un runtime más antiguo.
No lo incrementes para una columna aditiva y retrocompatible; hay un ejemplo práctico
de este criterio en `packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Un hash de los descriptores de tabla compilados (`v2:…` desde 0.31), emitido en el
manifiesto del bundle y reflejado por un SDK generado en la cabecera `x-corabase-schema`
(`SCHEMA_VERSION_HEADER`). Existe para que la plataforma pueda decir "esta aplicación
se compiló contra un esquema más antiguo" en lugar de fallar misteriosamente en la primera petición.

`cora generate-sdk` escribe el valor en `schema.meta.ts`; pásalo al cliente para enviarlo:

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

El backend lee esa cabecera en cada petición de datos. El desajuste (drift) nunca
rechaza una llamada —un SDK con una versión de esquema por detrás suele ser compatible,
y desplegar el backend antes que el frontend es el orden normal de despliegue—, pero
cuando una petición falla con un error 400 o 404, el error lleva el desajuste como su causa:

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

De este modo, una columna renombrada se interpreta como "tu SDK está desactualizado,
vuelve a generarlo" en lugar de como un campo que tus propios tipos insisten que
existe. A una petición exitosa nunca se le notifica.
`CLIENT_SCHEMA_STALE` lo recibe un SDK de 0.43 o posterior; un llamador más antiguo lee la misma causa como `SCHEMA_DRIFT`, como siempre (vea más abajo).

Cubre **únicamente tablas** —sus descriptores compilados, en los que un hook es un
indicador de presencia. El código de un hook o la edición de una función no cambia
el contrato del cliente y no debe invalidar cada SDK generado. Debido a que la versión
0.31 trasladó el hash de colecciones a descriptores, cada base de datos estampada
con `v1:` reporta el cambio una vez, con el reestampado (arrancar el propietario
del esquema o `cora db push`), y cada SDK generado se detecta como desactualizado una vez.

### Quién está llamando

<span class="since-badge" data-since="0.43">Desde 0.43</span>

Tres señales de identificación adicionales, ninguna de las cuales bloquea nada por sí sola:

- **`GET /api/meta/schema-version`** no requiere autenticación y responde con el
  `schemaVersion` del proyecto *y* su `runtime` (`version` y `contract`). Un trabajo
  de CI que compare su SDK generado contra un proyecto en vivo no necesita
  credenciales, y tampoco las necesita un cliente que pregunte con qué runtime se está comunicando.
- **`x-corabase-client: js/<version>`** se incluye en cada petición que envía
  `@corabase/client`, y como `client` en el frame `AUTHENTICATE` del socket de tiempo
  real. El servidor lo registra y no rechaza nada por él. Es la forma en que un
  servidor puede saber qué SDK lo siguen llamando antes de que cambie una forma de
  red; una petición sin él procede de un SDK anterior a 0.43 o de otra cosa.

  También decide qué forma toma una respuesta donde una forma cambió para 1.0. Un frontend desplegado conserva el SDK con el que se compiló mientras se actualiza el runtime que tiene debajo, así que un servidor responde con una forma cambiada solo a un SDK que la lee: `js/<version>` igual o superior a `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` en `@corabase/server`; cualquier prerelease de 0.43 y cualquier release candidate de 1.0 cuentan). Todos los demás, incluido un llamador que no envía la cabecera, reciben durante 1.x las respuestas de antes de 0.43:

  |   | Un SDK de 0.43 o posterior | Los demás |
  | --- | --- | --- |
  | Base de datos por detrás del código (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` obsoleto, como `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sin objeto | `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sin archivo | `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame de socket `error` | `payload.error` es `{ message, code }`; campos de enrutamiento solo arriba | `payload.error` una cadena simple sin código, repetida como `error` arriba; `channel` también en `payload` |
  | Frame de socket `ERROR` sobre un canal | `channel` solo arriba | `channel` arriba y en `payload` |

  El socket decide por el `client` del frame `AUTHENTICATE`; un socket que no ha iniciado sesión recibe las respuestas de antes de 0.43. Los nombres de las peticiones no están condicionados: un servidor lee la grafía de 1.0 y la anterior (`limit` y `maxResults`, `after` y `pageToken` en un listado de almacenamiento; `vectorSearch` y `vector_search`, `vectorDistance` y `vector_distance`, `vectorThreshold` y `vector_threshold`, `onConflict` y `on_conflict` en la API de datos). El envelope y el frame de error del socket se publican como JSON Schemas: `https://corabase.dev/schemas/error-envelope.json` y `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** se incluye en cada petición a `cora cloud`.
  El formato de red del plano de control avanza más rápido que lo publicado en npm,
  por lo que necesita ser capaz de responder a un cliente antiguo con `CLI_TOO_OLD`
  y la versión mínima requerida —lo cual solo puede hacer para un cliente que declare quién es.

### 6 — Identificadores derivados de base de datos

Cada nombre que este framework calcula por sí mismo en lugar de recibirlo explícitamente:
una columna de clave foránea, una restricción de clave foránea, una tabla de unión
(junction table) y sus dos columnas clave, un tipo enum, el nombre de una política, la
columna `snake_case` correspondiente a una clave de columna en `camelCase`. Desde 0.31
las tablas se declaran con `defineTable`, que deriva exactamente los mismos nombres que
derivaba una colección para un esquema equivalente; `cora migrate collections-to-tables`
lo demuestra por proyecto comparando el SQL generado byte por byte.

> **Un identificador derivado queda congelado en el momento en que una versión lo emite.**

No "congelado hasta la próxima versión major" — congelado. El razonamiento es diferente
al de los otros cinco contratos, y más estricto. Aquellos están versionados, por lo que
un desajuste puede ser *detectado* y rechazado. Este no puede: el nombre se escribe en la
base de datos de un cliente el día que despliega, y no hay un sello de versión en una
columna. Cada base de datos aprovisionada por cada versión que se haya publicado lleva
lo que haya derivado, y ningún código en este repositorio puede acceder y renombrarlas todas.

La versión 0.13 es el ejemplo práctico. `generateForeignKeyName` aprendió a singularizar
correctamente — `categorie_id` → `category_id`, `addres_id` → `address_id` —, lo cual es
inequívocamente la mejor derivación, y rompió cada base de datos existente que tenía un
plural irregular. Boot-ensure migró la columna, por lo que los datos sobrevivieron; el
archivo `schema.generated.ts` versionado en el proyecto no lo hizo, y el arranque falló
en una columna que existía. Tres commits, una nueva prueba de costura (seam test) y una
entrada permanente en las notas de actualización, a cambio de un nombre de columna con
mejor aspecto que nadie había solicitado.

**Si una derivación es genuinamente errónea**, se modifica para las tablas creadas
*a posteriori*, bajo una estrategia de nomenclatura registrada en el proyecto —nunca
retroactivamente, y nunca como efecto secundario de mejorar la función subyacente.

**La única anulación legítima** es un cambio que hace que el código coincida con un nombre
que la base de datos *ya tiene*. El ejemplo práctico es el truncamiento de identificadores:
Postgres recorta silenciosamente un identificador a 63 bytes, por lo que un nombre de
restricción derivado más largo nunca fue el nombre en el catálogo —la derivación describía
un objeto que no existía bajo esa grafía, y boot-ensure volvía a emitir `ADD CONSTRAINT`
en cada arranque porque su comparación nunca coincidía. Truncar en la construcción cambia
lo que este repositorio *deriva* y no cambia nada de lo que cualquier base de datos
desplegada *contiene*. Esa es la prueba que se debe aplicar: no si "es mejor el nuevo nombre",
sino si "alguna base de datos existente tiene que cambiar".

El otro caso donde un nombre puede cambiar es un conjunto de nombres que nunca podrían
coexistir. Una regla que abarcaba varias operaciones en una tabla de 42 bytes o más derivaba
`<table>_default_admin_write_insert`, `_update` y `_delete`, y las tres se recortaban a
los mismos 63 bytes. Postgres guardaba una sola política, DELETE, y rechazaba cada INSERT
y UPDATE de administrador. Solo cuando los nombres de una regla colisionan de esta forma se
derivan priorizando el sufijo, como `<head>_<hash8>_<op>`. Cada nombre que funciona hoy
conserva su grafía. El siguiente arranque o push elimina la única política truncada y crea
una política para cada operación.

Lo único que siempre es seguro es *reconocer* un nombre antiguo para poder migrarlo:
`legacyForeignKeyName` existe para ser detectado, nunca para ser generado, y la línea
base también fija esas detecciones. Eliminar una desharía la migración silenciosamente
en cada base de datos que aún conserve esa grafía.

**La barrera (gate).** `tooling/scripts/derived-names.mts` ejecuta un fixture de prueba
de esfuerzo de nomenclatura —plurales irregulares, una terminación en `ss`, un acrónimo,
una unión a partir de un slug en plural, anulaciones explícitas, un slug lo suficientemente
largo como para truncarse— a través de ambos generadores de DDL de esquema, y genera cada
identificador que cualquiera de los dos nombre:

```bash
pnpm check:derived-names
```

Una línea modificada o eliminada falla como una ruptura de contrato, mostrando la grafía
anterior y la nueva una al lado de la otra. Un cambio puramente aditivo también falla,
pero con la indicación "regenerate", de modo que la línea base no pueda desajustarse
por debajo de nadie.

También garantiza que `cora db push` y el boot-ensure del runtime administrado deriven
los *mismos* nombres, lo cual es un segundo contrato oculto dentro del primero: compilan
las mismas tablas a través de código diferente, y un proyecto que se haya subido con push
una vez y arrancado después no debe terminar con dos esquemas distintos.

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

## Las barreras (gates) que sostienen esto

Nada de lo anterior es una simple convención: cada elemento cuenta con una prueba que
falla cuando se rompe:

| Barrera (Gate) | Qué garantiza |
|---|---|
| `pnpm verify:corpus` | cada estructura de bundle jamás lanzada, arrancada en el runtime actual. Los fixtures en `tests/fixtures/bundles/` están **escritos a mano y congelados**: un fixture que el constructor regenera cambia cada vez que el constructor cambia |
| `pnpm verify:selfhost` | un bundle real compilado, empaquetado, arrancado y consultado tal como lo haría un navegador |
| `upgrade-e2e.test.ts` | esquemas de bases de datos antiguos (`schema-snapshots/`) recibidos por el runtime actual |
| `tests/e2e/tests/cli-init-e2e.ts` | un proyecto generado a partir de un scaffold instalado desde **tarballs reales**, no desde enlaces de workspace |
| `tests/e2e/tests/client-sdk-e2e.ts` | la ruta del usuario final: registro → inicio de sesión → lecturas con alcance de RLS → refresco → almacenamiento → tiempo real |
| `pnpm check:derived-names` | cada columna, restricción, tabla de unión, enum y nombre de política que el framework deriva, y que el arranque y `db push` los deriven de forma idéntica |
| `pnpm rls:check` | las políticas del esquema generado |
| `pnpm check:api-surface` | cada exportación, y sus miembros, de los cinco paquetes que proporciona la imagen —`@corabase/server`, `types`, `client`, `common`, `utils`— más tres subrutas, `@corabase/server/functions`, `@corabase/server/schema` y `@corabase/common/migrate`, contra las ocho secciones de `contracts/server.api.txt`. Estos son los paquetes que `infra/docker/entrypoint.mjs` enlaza simbólicamente sobre las copias propias de un bundle desplegado, por lo que eliminar una exportación de uno de ellos no es un error de compilación para nadie: es un fallo de arranque en toda la flota, durante un despliegue que nadie solicitó |
| `pnpm check:surfaces` | una línea base por cada superficie pública en `contracts/surfaces/`: `http.txt` (rutas, nombres de consulta, códigos de error), `wire.txt` (cabeceras, cookies, frames de socket, roles, las funciones SQL `cora.*`, prefijos de claves de API), `cli.txt` (comandos y flags), `config.txt` (claves de `corabase.json`), `env.txt` (variables de entorno) y `deprecated.txt` (alias que los editores no pueden ver), que debe seguir vacío y falla cuando no lo está. En las demás, una eliminación falla, en local y en CI, hasta que se registra a propósito; una adición se escribe en el archivo y se advierte en CI. Consulta [Aún no protegido por barreras](#aún-no-protegido-por-barreras) |
| `pnpm check:surfaces:exports` | las exportaciones `.d.ts` compiladas de `@corabase/app`, `cms`, `server-postgres`, `studio` y `ui`, contra `contracts/surfaces/exports.txt`, y cada exportación de JavaScript de los cinco paquetes que aporta la imagen, incluidos los nombres ocultos en sus tipos, contra `runtime-exports.txt`. Aplicada como la anterior. Se ejecuta después de la compilación y rechaza un `dist` desactualizado |
| `pnpm test:gates` | las pruebas propias de las barreras, sobre fixtures —ochenta archivos, entre ellos `check:api-surface` y la verificación de incremento de versión más abajo—, por lo que una barrera que deje de detectar lo que protege falla aquí. `check:api-surface` pasó toda su vida sin poder detectar si un miembro desaparecía de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | que el nivel de incremento bajo el cual se publica una versión coincida con lo que la versión hizo a las líneas base anteriores; ejecutado por `publish.yml` antes de que se estampe el registro de cambios |
| CI de saas | el plano de control compilado contra `main` de este repositorio, en sus propios pushes y ejecuciones nocturnas |

**Registra un fixture de bundle y un snapshot de esquema una vez por versión.** El valor de
ambos corpus radica enteramente en qué tan atrás llega el más antiguo, y ninguno puede
completarse retroactivamente después de los hechos.

### Aún no protegido por barreras

La tabla anterior es lo que se mantiene garantizado. Estas son las partes de la política
que aún nada garantiza, listadas para que nadie suponga una promesa en ellas:

- **Las líneas base de las superficies fijan nombres, no formas.** `check:surfaces` y
  `check:surfaces:exports` fallan cuando un nombre desaparece del formato de red HTTP,
  la CLI, `corabase.json`, las variables de entorno o las exportaciones de los paquetes
  de administración. Una modificación en el cuerpo de una respuesta sigue detectándose
  solo con una suite e2e que casualmente lo lea, salvo el sobre de error y el frame de
  error del socket, que tienen un JSON Schema. Tampoco tienen línea base lo que un comando
  de la CLI imprime con `--json` cuando termina bien ni las columnas de las tablas `cora`.
- **`data:stage` y `admitScopes` de `defineFunction` son experimentales.** Sirven a la cola
  de revisión, que aún no está publicada, y todavía pueden cambiar de nombre.
- **Las correcciones llegan solo a la versión menor más reciente.** Ninguna versión menor
  anterior recibe correcciones, tampoco las de seguridad. El periodo de obsolescencia es la
  regla de dos versiones de [Lo que promete 1.0](#lo-que-promete-10).
- **Una publicación en CI no registra ninguno de los dos corpus.** El flujo de trabajo de
  publicación no registra ningún fixture de bundle ni snapshot de esquema; solo el script de
  publicación local lo intenta, y emite una advertencia en lugar de detenerse cuando no puede.
  Las versiones 0.18 a 0.21 no tienen ningún snapshot de proyecto registrado.

## Modificar un contrato

1. Decide cuál de los seis es. La mayoría de los cambios no son ninguno de ellos —pero
   que no sea "ninguno de los seis" no significa que no sea "polémico"—. Eliminar o renombrar
   una exportación de `@corabase/server`, o un miembro de esta, no pertenece a ninguno de
   los seis y es el cambio individual más peligroso en el repositorio, porque el código que
   rompe ya está compilado y no se recompilará. `pnpm check:api-surface` es lo que mantiene
   esa línea, y [Lo que promete 1.0](#lo-que-promete-10) indica qué nombres están congelados.
2. Añade primero un fixture o snapshot para la estructura **antigua** y comprueba que pase.
3. Realiza el cambio e incrementa la constante.
4. Confirma que el fixture antiguo siga pasando, o que ahora falle *con el mensaje que
   un usuario necesitaría*. Ambos son resultados válidos; el silencio no lo es.
5. Para el contrato 3, planifica la recompilación de cada bundle desplegado antes de fusionar (merge).
6. El contrato 6 es la excepción a los pasos 3 y 4: no hay ninguna constante para incrementar
   ni versión para rechazar, porque una columna no lleva ningún sello de versión. El paso que
   los reemplaza es decidir no hacer el cambio —consulta la sección anterior para ver cómo es la alternativa—.

## Relacionado

- [Actualización](/docs/upgrading/) — qué se rompió realmente, versión por versión
- [Registro de cambios](/docs/changelog/) — cada cambio, incluidos aquellos que no rompieron nada
- [Runtime y bundles](/docs/architecture/runtime-and-bundles/) — contrato 3 — el formato de bundle contra el que ya está compilado un proyecto desplegado
