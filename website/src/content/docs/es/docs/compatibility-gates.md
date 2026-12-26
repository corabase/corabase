---
sourceHash: eddafdad8be403f3
slug: es/docs/compatibility-gates
title: Barreras de compatibilidad
description: Los tests que sostienen lo que Corabase promete entre versiones, lo que ningún test sostiene todavía y los pasos para cambiar un contrato versionado.
---

Los tests que sostienen lo que [Compatibilidad](/docs/compatibility/) promete, y los pasos para
modificar un contrato. Esta página es para quienes trabajan en Corabase mismo.

Ninguna de las promesas de [Compatibilidad](/docs/compatibility/) es una convención: cada una tiene un test que falla cuando se rompe:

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
| `pnpm check:surfaces` | una línea base por cada superficie pública en `contracts/surfaces/`: `http.txt` (rutas, nombres de consulta, códigos de error), `wire.txt` (cabeceras, cookies, frames de socket, entregas de webhooks, roles, las funciones SQL `cora.*`, prefijos de claves de API), `cli.txt` (comandos y flags), `config.txt` (claves de `corabase.json`), `env.txt` (variables de entorno), `sdk.txt` (el cliente: cada miembro al que se llega desde lo que exporta `@corabase/client`, a cualquier profundidad, con sus parámetros, opciones y respuestas), `authoring.txt` (lo mismo para el código del backend: `corabase`, lo que reciben una función, un hook, un cron y un trabajo, los constructores del esquema) y `deprecated.txt` (alias que los editores no pueden ver), que debe seguir vacío y falla cuando no lo está. En las demás, una eliminación falla, en local y en CI, hasta que se registra a propósito; una adición se escribe en el archivo y se advierte en CI. Consulta [Aún no protegido por barreras](#aún-no-protegido-por-barreras) |
| `pnpm check:surfaces:exports` | las exportaciones `.d.ts` compiladas de `@corabase/app`, `cms`, `server-postgres`, `studio` y `ui`, contra `contracts/surfaces/exports.txt`, y cada exportación de JavaScript de los cinco paquetes que aporta la imagen, incluidos los nombres ocultos en sus tipos, contra `runtime-exports.txt`. Aplicada como la anterior. Se ejecuta después de la compilación y rechaza un `dist` desactualizado |
| `pnpm check:surfaces:recorded` | la forma de lo que responde un servidor en marcha, grabada sobre PGlite: `responses.txt` (claves y tipos JSON de las respuestas HTTP y los frames de socket, para un SDK anterior a 0.43 y otro desde esa versión), `cli-json.txt` (lo que un comando imprime con `--json` cuando termina bien) y `cora-tables.txt` (las tablas y columnas del esquema `cora`, sujetas porque un servidor más antiguo puede estar en marcha sobre la misma base de datos). Una clave que desaparece o cambia de tipo falla; una nueva pasa hasta que se graba. `pnpm test` ejecuta los mismos tres tests. Consulta [Aún no protegido por barreras](#aún-no-protegido-por-barreras) |
| `pnpm test:gates` | las pruebas propias de las barreras, sobre fixtures —ochenta y cuatro archivos, entre ellos `check:api-surface` y la verificación de incremento de versión más abajo—, por lo que una barrera que deje de detectar lo que protege falla aquí. Una de ellas, `compatibility.test.mjs`, compara las tablas de [Compatibilidad](/docs/compatibility/) con las líneas base anteriores. `check:api-surface` pasó toda su vida sin poder detectar si un miembro desaparecía de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | que el nivel de incremento bajo el cual se publica una versión coincida con lo que la versión hizo a las líneas base anteriores; ejecutado por `publish.yml` antes de que se estampe el registro de cambios |
| CI de saas | el plano de control compilado contra `main` de este repositorio, en sus propios pushes y ejecuciones nocturnas |

**Registra un fixture de bundle y un snapshot de esquema una vez por versión.** El valor de
ambos corpus radica enteramente en qué tan atrás llega el más antiguo, y ninguno puede
completarse retroactivamente después de los hechos.

## Aún no protegido por barreras

La tabla anterior es lo que se mantiene garantizado. Estas son las partes de la política
que aún nada garantiza, listadas para que nadie suponga una promesa en ellas:

- **Las formas grabadas terminan donde termina la grabación.**
  `check:surfaces:recorded` compara las respuestas de un escenario fijo, así que nada sujeta
  una clave que solo aparece en un caso al que el escenario no llega. `/mcp`, el flujo
  `/api/oauth`, las subidas reanudables, el inicio de sesión con un proveedor y `/metrics`
  no están en él, ni la mayor parte de `/api/admin`. `cli-json.txt` lista los comandos que
  no graba, entre ellos la mayoría de `cora cloud`.
- **El nivel de incremento de una versión no lee `sdk.txt` ni `authoring.txt`.** Allí una línea
  es una firma completa, así que un argumento opcional nuevo la cambia igual que una ruptura.
  Quien registra una línea cambiada decide cuál de las dos cosas es, y escribe la entrada
  `### Breaking` cuando es una ruptura.
- **`data:stage` y `admitScopes` de `defineFunction` son experimentales.** Sirven a la cola
  de revisión, que aún no está publicada, y todavía pueden cambiar de nombre.
- **Las correcciones llegan solo a la versión menor más reciente.** Ninguna versión menor
  anterior recibe correcciones, tampoco las de seguridad. El periodo de obsolescencia es la
  regla de dos versiones de [Lo que promete 1.0](/docs/compatibility/#what-10-promises).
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
   esa línea, y [Lo que promete 1.0](/docs/compatibility/#what-10-promises) indica qué nombres están congelados.
2. Añade primero un fixture o snapshot para la estructura **antigua** y comprueba que pase.
3. Realiza el cambio e incrementa la constante.
4. Confirma que el fixture antiguo siga pasando, o que ahora falle *con el mensaje que
   un usuario necesitaría*. Ambos son resultados válidos; el silencio no lo es.
5. Para el contrato 3, planifica la recompilación de cada bundle desplegado antes de fusionar (merge).
6. El contrato 6 es la excepción a los pasos 3 y 4: no hay ninguna constante para incrementar
   ni versión para rechazar, porque una columna no lleva ningún sello de versión. El paso que
   los reemplaza es decidir no hacer el cambio —consulta [6 — Identificadores derivados de base de datos](/docs/compatibility-contracts/#6--derived-database-identifiers) para ver cómo es la alternativa—.
