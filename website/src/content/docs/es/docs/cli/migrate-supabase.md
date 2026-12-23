---
sourceHash: 38bd0b725e2a9dc9
title: "CLI: Migrar desde Supabase"
sidebar_label: Migrar desde Supabase
description: "cora migrate supabase convierte una base de datos de Supabase o una carpeta supabase/migrations en un proyecto de Corabase: tablas, políticas, cuentas, buckets, funciones y triggers, con un informe de lo que necesita a una persona."
---

## Descripción general

`cora migrate supabase` lee el esquema de un proyecto de Supabase y escribe a partir de él
un proyecto de Corabase, con un informe de lo que se convirtió, lo que necesita a una
persona y lo que no se pudo trasladar.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

Convierte el esquema. Las cuentas, las filas y los archivos no se copian; la
[receta de migración](/docs/recipes/migrate-from-supabase/) trata de eso, de las edge
functions y del despliegue.

## El origen

El primer argumento es uno de estos:

- **Una carpeta `supabase` o `supabase/migrations`.** Las migraciones se ejecutan en un
  Postgres dentro del propio proceso del comando, y `config.toml` dice qué
  esquemas servía la API y qué buckets existen. `seed.sql` no se lee. Una
  migración que no se ejecuta detiene el comando con su archivo y su línea, y
  no se escribe nada.
- **Una cadena de conexión**, con el rol `postgres`. Úsala cuando la base de datos
  tiene cambios que no están en ninguna migración. La conexión va cifrada, salvo que la URL
  diga `sslmode=disable` o nombre esta máquina. Supabase firma sus propios certificados,
  así que uno solo se comprueba con `sslmode=verify-full&sslrootcert=<file>`.

El origen solo se lee. Una base de datos recibe una única transacción de solo lectura, que
se revierte.

El segundo argumento es el directorio del proyecto (`./corabase-app` por defecto). Si es
nuevo, primero se genera la estructura del proyecto. En un proyecto de Corabase que ya existe
se añaden los archivos nuevos. Los archivos de cuentas, almacenamiento y recursos que escribió
`cora init` se sustituyen si nadie los ha editado. Si cualquier otro archivo ya está ahí con otro
contenido, el comando lo nombra y no escribe nada, salvo que pases `--force`,
que conserva tu versión como `<file>.before-migration`. Un `.env` existente nunca
se cambia.

## Opciones

| Opción | Qué hace |
|---|---|
| `--dry-run` | Imprime el informe y no escribe nada |
| `--json` | Imprime el informe como un único documento JSON |
| `--force` | Sustituye archivos que el proyecto ya tiene, y guarda una copia de cada uno. `backend/schema/index.ts` se fusiona, no se sustituye |
| `--expose-schema <name>` | Permite que las peticiones lleguen también a las tablas de este esquema, bajo sus políticas. Repítela para varios |

El comando termina con 0 cuando escribió el proyecto (o, con `--dry-run`, lo planificó),
aunque queden cosas para una persona. Un script lee `items` en `--json` y
busca un `outcome` de `needs-a-person` o `not-carried`. Termina con 1 cuando
no se escribió nada.

## Qué escribe

| En Supabase | En el proyecto |
|---|---|
| Tablas, relaciones, checks, índices simples | `backend/schema/<table>.ts` |
| Políticas | el `rls` de la tabla |
| `auth.users` | una tabla de cuentas: `cora.users`, o `cora.auth_users` cuando el origen tiene una tabla llamada `users` |
| Funciones y triggers | `backend/sql/10-functions.sql` y `20-triggers.sql` |
| Otros índices, restricciones `EXCLUDE`, claves foráneas de varias columnas, valores por defecto que llaman a una función | `backend/sql/30-constraints.sql` |
| Desactivar y volver a activar los triggers trasladados mientras se cargan las filas | `scripts/before-rows.sql` y `after-rows.sql` |
| Buckets, y las políticas sobre `storage.objects` | `backend/resources.ts` y `backend/storage.ts` |
| Lo que hay que portar a mano | `backend/sql/_drafts.sql`, comentado |
| El informe | `SUPABASE-MIGRATION.md` |

Los ids siguen siendo `uuid`, y las cuentas conservan los ids que tenían. Donde una política o una
función llama a `auth.uid()`, pasa a llamar a `supabase.uid()`: una función que es del
proyecto, en `backend/sql/00-supabase.sql`, y que devuelve `NULL` para quien llama
sin haber iniciado sesión, como la de Supabase. El esquema `supabase` y sus funciones son
tuyos: consérvalos, cámbiales el nombre o elimínalos cuando ninguna política los use.

## Reglas de acceso

Ninguna tabla acaba más abierta a los usuarios de lo que estaba. Cuando el comando no puede
traducir una política exactamente, la enumera con su SQL y cierra la
tabla (`rls: "admin-only"`): llegan a ella los administradores y el propio código del servidor,
y nadie más hasta que escribas sus reglas.

Una tabla se cierra cuando:

- una política lee un claim del token que Corabase no lleva, como `app_metadata`;
- una política llama a una función que se ha retenido, o lee una tabla cuyas filas ya no
  pueden ver quienes la llaman;
- sus privilegios se conceden columna por columna;
- la seguridad a nivel de fila estaba desactivada, o activada sin ninguna política;
- la API no servía su esquema, y `--expose-schema` no lo nombra.

Cuando no se traslada un trigger que protege una tabla, las operaciones que protegía
quedan fuera de las reglas de la tabla.

Los administradores son nuevos: el rol `admin` de Corabase lee y escribe en todas las tablas,
incluidas las cerradas. A ninguna cuenta importada se le da ese rol.

Una política que usa `auth.email()` solo admite a quien llama una vez que su dirección está
verificada, y nunca a un invitado: cualquiera puede registrarse con una dirección que no es
suya. Una cuenta importada conserva el estado que tenía.

Cuando el origen no dice qué esquemas servía su API, el comando supone
`public` y el informe lo indica.

## Qué necesita a una persona

- **Funciones** que usan esquemas propios de Supabase (`auth.users`, `net`, `vault`),
  comprueban el rol de la base de datos con `current_user` o leen otros claims del token.
- **Triggers sobre `auth.users`**, como el que crea un perfil. Actívalo
  después de importar las cuentas, o escríbelo como un
  [hook de autenticación](/docs/backend/hooks/).
- **Funciones que la aplicación llamaba con `supabase.rpc()`**. Declara cada una con
  [`defineRpc`](/docs/backend/rpc/).
- **Vistas, trabajos programados y edge functions.** Se enumeran, no se convierten.
- **Políticas de almacenamiento** que comprueban algo más que el bucket y una carpeta con el
  nombre de quien llama. Lo que permitían queda solo para administradores.
- **Buckets privados con archivos bajo `public/`.** Corabase sirve a cualquiera una clave que
  empieza por `public/`, en todos los buckets. Mueve esos archivos antes de
  copiarlos. El informe los cuenta cuando lee una base de datos en vivo.
- **Cuentas bloqueadas, eliminadas, de invitado o sin correo.** Los pasos del informe
  las traen desactivadas, para que se carguen las filas que apuntan a ellas. Una
  sin correo recibe una dirección provisional. `cora users update <id> --enable`
  activa una.
- **Segundos factores**, que no se importan: una cuenta así inicia sesión sin
  él hasta que su dueño lo configura de nuevo.
- **Tablas en las que se puede añadir pero no leer**, como un formulario de contacto, necesitan una
  opción en tu aplicación. Añade la fila con `returning: false`
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read)
  en REST). Si se le pide la fila nueva, la API rechaza la inserción, porque quien
  llama no puede leerla. En Supabase esto es `.insert()` sin `.select()`.
- **Límites de tamaño y de tipo de archivo de un bucket**, y claves foráneas diferibles.

Los valores que parecen credenciales se quitan de todos los archivos y del
informe: los formatos de clave conocidos, y lo que sigue a una cabecera, variable o parámetro de
URL con nombre de credencial (`Authorization`, `apikey`, `…_token`, `…_secret`). Una credencial
que parece una palabra corriente puede escaparse, así que lee el informe antes de
compartirlo.

Esto se enumera como no trasladado: las tablas sin clave primaria, las particiones, una tabla
llamada `index`, la segunda de dos tablas cuyos nombres solo difieren en el esquema o en las
mayúsculas, y las políticas sobre `realtime.messages`.

## Después

Lee "Needs a person" en el informe, instala las dependencias y haz push a una
base de datos nueva:

```bash
cora db push
```

La primera vez usa `cora db push`, no `cora db generate` y `cora db migrate`.
Una migración no ejecuta `backend/sql`, y las políticas pueden llamar a funciones de ahí.

Después sigue "Next steps" en el informe. Tiene los comandos para las cuentas y
las filas, con todos los esquemas que tienen tablas. Las filas se cargan en una sola transacción
con los triggers trasladados desactivados. Los comandos funcionan también con la base de datos de
desarrollo gestionada, y `cora db url` imprime la dirección que necesitan.

Nunca apuntes `DATABASE_URL` a la base de datos de Supabase: un push cambia la base de datos
que se le da.

## Próximos pasos

- **[Migración desde Supabase](/docs/recipes/migrate-from-supabase/)**: copiar las cuentas, las filas y los archivos (del paso 4 en adelante), portar las edge functions, desplegar
- **[Seguridad a nivel de fila](/docs/collections/security-rules/)**: escribir las reglas de una tabla que la migración cerró
- **[Procedimientos remotos](/docs/backend/rpc/)**: llamar desde la aplicación a una función SQL trasladada
