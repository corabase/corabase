---
sourceHash: 94fb8f0ba2c83e14
title: "Receta: Migración desde Supabase"
sidebar_label: Migración desde Supabase
description: "Mueve un proyecto de Supabase a Corabase: convierte el esquema con un comando, copia las cuentas, las filas y los archivos manteniendo los ID de usuario, migra las edge functions y despliega, todo desde la CLI."
---

## Descripción general

Esto traslada un proyecto de Supabase (tablas, seguridad a nivel de fila, funciones SQL y disparadores, usuarios, buckets de almacenamiento, edge functions) a un proyecto de Corabase, primero localmente y luego en [Corabase Cloud](/docs/deployment/cloud/). Para seguir ejecutando la aplicación sobre la base de datos de Supabase en lugar de abandonarla, consulta [Supabase](/docs/deployment/existing-database/#supabase) en la página de bases de datos existentes.

## 1. Convertir el esquema

`cora migrate supabase` lee tu carpeta `supabase` y escribe un proyecto de Corabase nuevo en `my-app`:

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

Si la base de datos tiene cambios que no están en ninguna migración, indica su cadena de conexión en lugar de la carpeta (panel de control de Supabase: Connect → Direct connection, con el rol `postgres`). En ambos casos el origen solo se lee. La [página del comando](/docs/cli/migrate-supabase/) detalla qué convierte y cómo.

Los ID siguen siendo `uuid` y las cuentas conservan los suyos. Ninguna tabla queda más abierta de lo que estaba: si una política no se pudo traducir con exactitud, su tabla queda cerrada para todos menos los administradores.

## 2. Leer el informe

`my-app/SUPABASE-MIGRATION.md` enumera en "Needs a person" lo que queda cerrado o desactivado hasta que decidas: escribe las reglas que deben tener esas tablas y migra las funciones que usaban los esquemas propios de Supabase o `pg_net` (para esas es mejor una [función personalizada](/docs/backend/custom-functions/)).

Su apartado "Next steps" tiene los comandos de los pasos 3 y 4 con tus propios esquemas y disparadores. Si difieren de los de esta página, ejecuta los del informe.

## 3. Crear la nueva base de datos

```bash
cd my-app
pnpm install
cora db push
```

Sin `DATABASE_URL`, esto usa la base de datos de desarrollo propia del proyecto. Apúntala a una base de datos nueva y vacía cuando te mudes a ella, y nunca a la de Supabase: un push cambia la base de datos que recibe.

El push crea las tablas, ejecuta los archivos SQL de `backend/sql` y luego crea las políticas. Úsalo la primera vez, no `cora db generate` y `cora db migrate`: una migración no ejecuta `backend/sql`.

Una función que el navegador llamaba con `supabase.rpc('fn')` se declara con [`defineRpc`](/docs/backend/rpc/), junto a las tablas. Luego se expone en `POST /api/rpc/<name>` y se ejecuta como el invocador bajo seguridad a nivel de fila, de modo que una función `SECURITY DEFINER` se comporta igual que en Supabase:

```ts
// backend/schema/rpc.ts, exported from backend/schema/index.ts
import { defineRpc, json } from "@corabase/server/schema";

export const getPublicProposal = defineRpc("get_public_proposal", {
    access: "public",                         // supabase's anon key; "authenticated" for signed-in only
    args: { token: json.string().required() } // validated before the function runs
});
```

```ts
// in the browser: supabase.rpc("get_public_proposal", { token })
const proposal = await corabase.rpc("get_public_proposal", { token });
```

Solo las funciones declaradas son invocables, y cada función `public` tiene límite de tasa. Una función que escriba datos necesita `write: true`.

## 4. Copiar los datos manteniendo los ID de usuario

Conserva los ID de usuario de Supabase para que cada `owner_id` continúe apuntando a su usuario: importa primero los usuarios con sus ID y luego las tablas de la aplicación. `cora users import` crea las cuentas con los ID que tenían, incluyendo sus hashes de contraseña de Supabase al pasar `--password-hashes bcrypt`, no envía correos y omite aquellos cuyo ID o correo ya exista, por lo que se puede volver a ejecutar. Llega a Corabase Cloud como cualquier otro comando de `cora users` (`--project <slug>`, o `--cloud` en un directorio vinculado).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

Informa de cada cuenta como creada, omitida o fallida junto con la causa, y sale con código 1 si alguna falla. Consulta [Importación de cuentas](/docs/cli/project/#importing-accounts) para ver las columnas que lee (`display_name` y `roles` también).

Luego, traslada las tablas de la aplicación utilizando `pg_dump` contra el origen y el destino. `TARGET_URL` es la cadena de conexión de la nueva base de datos: tu `DATABASE_URL` o, en Corabase Cloud, el `connectionString` que `cora cloud db connect --reveal` imprime durante su ejecución.

La exportación omite las cuentas bloqueadas, eliminadas, de invitado o sin correo: si se importara, una cuenta bloqueada podría volver a iniciar sesión. Los dos primeros comandos de abajo las añaden desactivadas, para que se carguen las filas que apuntan a ellas. Una cuenta sin correo recibe una dirección provisional. `cora users update <id> --enable` activa una cuenta.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

Las contraseñas se transfieren como sus hashes. Supabase almacena bcrypt en `auth.users.encrypted_password`, por lo que cada usuario inicia sesión con la contraseña que ya tiene, bajo el mismo ID de antes, y su primer inicio de sesión reemplaza el hash por el propio de Corabase. Una cuenta que no tenía contraseña (magic link, un proveedor) tendrá un `encrypted_password` vacío e iniciará sesión de la misma forma que lo hacía. Omite la columna y el flag para importar sin contraseñas: esos usuarios iniciarán sesión con un enlace mágico, un código por correo o un restablecimiento de contraseña.

## 5. Almacenamiento

Un bucket público de Supabase se asigna a un origen de [almacenamiento](/docs/backend/storage/) con rutas bajo `public/`, las cuales se sirven sin token. Copia los objetos con cualquier cliente S3, manteniendo sus claves.

## 6. Edge functions

Una edge function de Deno se convierte en una [función personalizada](/docs/backend/custom-functions/) en `backend/functions/`. Las sustituciones habituales:

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` dentro del handler |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` o `corabase.sql` en el servidor |
| un cliente con el JWT del usuario | `getSql(c)`: SQL como el invocador, bajo seguridad a nivel de fila |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([trabajo en segundo plano](/docs/backend/background-work/)) |

Supabase permite que una edge function se ejecute durante 150 s; el valor predeterminado de Corabase es 30 s. Una función que llame a un LLM debe declarar su propio tiempo de espera, el cual el servidor limita a `CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (300 s por defecto):

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Pasa `getSignal(c)` al `fetch` que llama al modelo para que la invocación se interrumpa si la solicitud se cancela. Consulta [el tiempo de espera propio de una función](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. Correo de inicio de sesión

El inicio de sesión mediante magic link o código por correo requiere un servicio de correo electrónico. Configura `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` y `SMTP_FROM` (`cora cloud env set` en Cloud). Sin ellos, la ruta responde con 503 y `cora cloud status` reporta `blockedOn: email_not_configured`.

## 8. Despliegue

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

El despliegue aplica `backend/sql` del mismo modo que `cora db push`: el bundle incluye los archivos, y el arranque de la nueva revisión ejecuta cada archivo nuevo o modificado una vez, después de las tablas y antes de las políticas. Un archivo que falle detiene el arranque e indica el archivo causante, garantizando que los errores se detecten durante el despliegue y no en la aplicación en ejecución.
