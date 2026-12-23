---
sourceHash: 3755a6df7682eba2
slug: es/docs/compatibility-contracts
title: Contratos versionados
description: Los seis contratos versionados entre un proyecto de Corabase, su bundle, el runtime y su base de datos — qué significa cada número, cómo falla un desajuste y cuándo se incrementa.
---

Los seis contratos de [Compatibilidad](/docs/compatibility/#the-versioned-contracts), uno por
uno: qué significa cada número, qué pasa cuando los dos lados no coinciden y cuándo se incrementa.

## 1 — `corabase` en `corabase.json`

Un rango semver, leído como `engines` en un `package.json`: qué versiones del runtime
acepta este proyecto. Llamado `corabase` en lugar de `runtime` deliberadamente, porque
`runtime` ya significa *quién es el dueño del proceso* (`managed` | `custom`) en una aplicación. Un
manifiesto escrito antes del cambio de nombre a Corabase dice `rebase`, y se sigue leyendo.

## 2 — `BUNDLE_FORMAT_VERSION` (actualmente 3)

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

## 3 — `RUNTIME_CONTRACT_VERSION` (actualmente 1)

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

## 4 — `AUTH_SCHEMA_VERSION` (actualmente 3)

Estampado en `cora.schema_meta` y comparado en el arranque. Un runtime **se niega a iniciar** contra una base de datos migrada por una versión más nueva del framework, en lugar de operar sobre una estructura que no comprende; durante un despliegue progresivo (rolling deploy), esa es la diferencia entre que la mitad de la flota devuelva errores y que la mitad de la flota se corrompa. Un runtime que ya está en marcha cuando otro más nuevo migra la base de datos sigue sirviendo: `/health` se queda en 200 y dice `notices: ["auth_schema_newer"]`. Otros dos avisos nombran el estado de la propia base de datos: `database_read_only` y `database_disk_full`.

La migración hacia adelante es automática: `ensureAuthTablesExist` actualiza una base
de datos más antigua. Ten en cuenta que este bloque de migración está deliberadamente
envuelto en `try/catch` y registra logs en lugar de lanzar excepciones —un arranque
renqueante es mejor que un bucle de reinicios (crash loop)—, por lo que **"arrancó"
no demuestra nada**. Cada aserción en la suite de actualización lee el catálogo o
los datos en su lugar.

**Increméntalo cuando** una migración no deba ser omitida por un runtime más antiguo.
No lo incrementes para una columna aditiva y retrocompatible; hay un ejemplo práctico
de este criterio en `packages/server-postgres/src/auth/ensure-tables.ts`.

## 5 — `manifest.schemaVersion`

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
`CLIENT_SCHEMA_STALE` lo recibe un SDK de 0.43 o posterior; un llamador más antiguo lee la misma causa como `SCHEMA_DRIFT`, como siempre (consulta más abajo).

Cubre **únicamente tablas** —sus descriptores compilados, en los que un hook es un
indicador de presencia. El código de un hook o la edición de una función no cambia
el contrato del cliente y no debe invalidar cada SDK generado. Debido a que la versión
0.31 trasladó el hash de colecciones a descriptores, cada base de datos estampada
con `v1:` reporta el cambio una vez, con el reestampado (arrancar el propietario
del esquema o `cora db push`), y cada SDK generado se detecta como desactualizado una vez.

### Quién está llamando

Tres señales de identificación adicionales, ninguna de las cuales bloquea nada por sí sola:

- **`GET /api/meta/schema-version`** no requiere autenticación y responde con el
  `schemaVersion` del proyecto *y* su `runtime` (`version` y `contract`). Un trabajo
  de CI que compare su SDK generado contra un proyecto en vivo no necesita
  credenciales, y tampoco las necesita un cliente que pregunte con qué runtime se está comunicando.
- **`x-corabase-client: js/<version>`** se incluye en cada petición que envía
  `@corabase/client`, y como `client` en el frame `AUTHENTICATE` del socket de tiempo
  real. El servidor no rechaza nada por él. Es la forma en que un
  servidor puede saber qué SDK lo siguen llamando antes de que cambie una forma de
  red; una petición sin él procede de un SDK anterior a 0.43 o de otra cosa.

  También decide qué forma toma una respuesta donde una forma cambió para 1.0. Un frontend desplegado conserva el SDK con el que se compiló mientras se actualiza el runtime que tiene debajo, así que un servidor responde con una forma cambiada solo a un SDK que la lee: `js/<version>` igual o superior a `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` en `@corabase/server`; cualquier prerelease de 0.43 y cualquier release candidate de 1.0 cuentan). Todos los demás, incluido un llamador que no envía la cabecera, reciben durante 1.x las respuestas de antes de 0.43. Esto es lo que cubre:

  |   | Un SDK de 0.43 o posterior | Los demás |
  | --- | --- | --- |
  | Base de datos por detrás del código (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` obsoleto, como `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sin nombrar un objeto | envoltorio `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sin nombrar un archivo | envoltorio `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame de socket `error` | `payload.error` es `{ message, code }`; campos de enrutamiento solo arriba | `payload.error` una cadena simple sin código, repetida como `error` arriba; `channel` también en `payload` |
  | Frame de socket `ERROR` sobre un canal | `channel` solo arriba | `channel` arriba y en `payload` |

  El socket decide por el `client` del frame `AUTHENTICATE`; un socket que no ha iniciado sesión recibe las respuestas de antes de 0.43. Los nombres de las peticiones no están condicionados: un servidor lee la grafía de 1.0 y la anterior (`limit` y `maxResults`, `after` y `pageToken` en un listado de almacenamiento; `vectorSearch` y `vector_search`, `vectorDistance` y `vector_distance`, `vectorThreshold` y `vector_threshold`, `onConflict` y `on_conflict` en la API de datos). El envelope y el frame de error del socket se publican como JSON Schemas: `https://corabase.dev/schemas/error-envelope.json` y `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** se incluye en cada petición a `cora cloud`.
  El formato de red del plano de control avanza más rápido que lo publicado en npm,
  por lo que necesita ser capaz de responder a un cliente antiguo con `CLI_TOO_OLD`
  y la versión mínima requerida —lo cual solo puede hacer para un cliente que declare quién es.

## 6 — Identificadores derivados de base de datos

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

Dos nombres de este tipo están en cada base de datos con columnas de búsqueda: `rebase_search_text` y `rebase_search_unaccent`, funciones en `public` que llaman las propias expresiones de las columnas. Conservan esos nombres.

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

## Relacionado

- [Compatibilidad](/docs/compatibility/) — lo que promete 1.0, y lo que no está congelado
- [Barreras de compatibilidad](/docs/compatibility-gates/) — los tests que sostienen estos contratos
- [Runtime y bundles](/docs/architecture/runtime-and-bundles/) — cómo se encuentran un bundle y un runtime
