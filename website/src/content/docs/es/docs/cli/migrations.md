---
sourceHash: a16e97961a03359f
slug: es/docs/cli/migrations
title: "Migraciones"
sidebar_label: "Migraciones"
description: "Escribir un cambio de esquema en un archivo SQL, revisarlo y aplicarlo en producción: cora db generate, cora db migrate, la línea base de una base de datos que Corabase ya ha preparado, y cambiar el nombre de una columna sin perder sus datos."
---

En producción, lo mejor es que un cambio en una tabla sea un archivo SQL que alguien haya leído. Esta
página tiene los comandos que escriben y aplican esos archivos. Las otras formas en que un cambio llega a
PostgreSQL están en [Generación de esquemas](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

Genera archivos de migración SQL a partir de cambios en el esquema:

```bash
cora db generate
```

**Qué hace:**
- Compara el esquema de Drizzle contra el estado que construyen las migraciones en `drizzle/migrations/`, no contra tu base de datos
- Genera archivos de migración SQL con marca de tiempo en `backend/drizzle/migrations/`
- Los archivos se pueden revisar, editar y confirmar en el control de versiones
- Especifica cada
  instrucción de la nueva migración que destruya datos, utilizando la misma comprobación que ejecuta `db push`
  antes de aplicar cambios: una tabla, columna, esquema, vista o tipo eliminado, un
  `TRUNCATE`, un cambio de tipo de columna que pueda perder valores, un cambio de clave primaria,
  o la eliminación de una restricción CHECK o EXCLUDE presente en la base de datos. Aún
  así escribe el archivo y sale con código 0, por lo que advierte y no rechaza la operación.
- Concluye indicando los siguientes
  pasos: `cora db migrate` y, para la primera migración de un proyecto, la opción
  `--baseline <version>` que necesita una base de datos que el arranque ya ha configurado. Las migraciones
  posteriores no incluyen línea de baseline, ya que si una migración destructiva se estableciera como línea base
  omitiría su `DROP`; además, una ejecución que no genere migraciones simplemente indicará eso.
- Escribe dos archivos cuando añades una etiqueta a un enum y la usas en el mismo cambio:
  `<version>_<name>_enum_labels.sql` y después el resto. PostgreSQL rechaza una etiqueta en la
  transacción que la añade. Conserva ambos, en ese orden.

**Un CHECK añadido por una migración tuya será eliminado por la siguiente.** `db generate`
calcula las diferencias de tus archivos de migración, no de la base de datos, y Atlas no tiene forma de excluir un
objeto de esa diferencia. Por lo tanto, una restricción CHECK o EXCLUDE que hayas escrito manualmente en una
migración, y que ninguna tabla pueda declarar, volverá como
`ALTER TABLE … DROP CONSTRAINT …` en la siguiente migración generada, combinada en
la misma instrucción que el cambio real. El reporte mencionado indica esa eliminación cuando
la base de datos ya contiene la restricción; pero no la elimina del
archivo. Borra la cláusula antes de ejecutar `cora db migrate`, o permite que
`cora db migrate --refuse-destructive` se detenga en ella. `db push` lee la
base de datos y conserva la restricción.

Las migraciones generadas son archivos SQL planos: puedes inspeccionarlos y modificarlos antes de aplicarlos.
Después de una edición, pon al día la suma de comprobación de `atlas.sum`. Sin eso, `cora db migrate` se detiene, dice que el archivo se cambió después de generarse e imprime este comando. Ejecútalo solo si ninguna base de datos ha ejecutado aún el archivo. Si alguna ya lo hizo, deja el archivo como estaba y escribe el cambio como una migración nueva.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Ejecuta todas las migraciones pendientes:

```bash
cora db migrate
```

**Qué hace:**
- Lee `drizzle/migrations/` en busca de migraciones no aplicadas
- Las aplica en orden a la base de datos
- Realiza un seguimiento de las migraciones que se han aplicado
- Sella las
  políticas de seguridad a nivel de fila de la misma manera que lo hacen `db push` y el arranque del servidor, de modo
  que el primer arranque después de una migración las deje intactas en lugar de recrear cada
  una. Una migración se escribió a partir de las tablas de su momento, por lo que una política solo se
  sella cuando coincide exactamente con lo que genera su regla en la actualidad: migrate la genera
  nuevamente a partir de su regla con otro nombre, en una transacción que revierte, y
  compara lo que almacenó Postgres, tal como hace `db push --dry-run`. Una política que
  difiera no recibe sello, y el siguiente arranque reaplicará su tabla
- Nombra cada migración que no ejecutó por ser más antigua que la primera que ejecutó esta base de datos.
  Un archivo así nunca se ejecuta aquí. Cámbiale el nombre para que su versión quede la última, ejecuta
  `atlas migrate hash` como arriba y migra de nuevo

`--refuse-destructive`
hace que, en su lugar, rechace la operación. Realiza primero un dry-run de las migraciones pendientes. Si alguna
instrucción destruye datos, según la misma comprobación que usan `db push` y `db generate`,
lista dichas instrucciones y sale con código 1. No aplica nada, ni siquiera los archivos
anteriores a esa instrucción. Sin el flag, `db migrate` se comporta como siempre y
aplica cada archivo pendiente:

```bash
cora db migrate --refuse-destructive
```

Una migración que reconstruye una columna de búsqueda la elimina primero, por lo que esta opción también
rechazará esa migración. Lee la lista que imprime y luego ejecuta `cora db migrate`
sin la opción para aplicarla.

### Establecer una línea base (baseline) en una base de datos que Corabase ya ha iniciado

Cada arranque de Corabase asegura el esquema y `cora db push` lo aplica directamente. Por lo tanto, una base de datos en la que se haya ejecutado cualquiera de los dos ya contiene las tablas y tipos que crearía la primera migración. En una base de datos de este tipo sin historial de migraciones, `cora db migrate` no ejecuta nada: indica las tablas que ya están presentes y el comando a ejecutar, con una versión ya completada. Es la anterior a la primera migración, después de la inicial, que elimina, renombra, cambia un tipo o escribe filas, porque un arranque nunca hace eso, o la más reciente si ninguna migración lo hace. No registra la línea base automáticamente.

No hay ningún problema con la migración: la base de datos se aprovisionó de otra manera. Registra el estado en el que ya se encuentra una sola vez; el mismo comando ejecutará las migraciones posteriores y cualquier `cora db migrate` futuro será una ejecución común:

```bash
cora db migrate --baseline 20260906101530
```

La versión es el prefijo numérico del archivo de migración que describe lo que hay en la base de datos *ahora*. Esa migración y todo lo anterior a ella se registran como aplicados; todo lo posterior se ejecuta. El arranque nunca elimina, renombra ni escribe filas, así que una migración que lo haga tiene que ejecutarse: establece la línea base en la versión anterior a ella, salvo que esta base de datos ya tenga ese cambio, por `cora db push` o porque se configuró por primera vez después de él. En una base de datos contra la que nunca se haya arrancado nada, no es necesaria una línea base: ejecuta las migraciones directamente.

Lo mismo sucede más adelante en el flujo habitual: editas una tabla mientras `cora dev` está en ejecución y el arranque añade la columna antes de que `cora db generate` escriba la migración que la añade, por lo que `cora db migrate` se detiene en `column … already exists (42701)`. Establece la línea base de esa migración de la misma manera. `--baseline` funciona en una base de datos que ya registra migraciones: marca todo hasta esa versión como aplicado con `atlas migrate set` y lo notifica, o indica que no hay nada que registrar cuando el historial ya la alcanza. Una versión que ningún archivo en `drizzle/migrations` posea se rechaza antes de que se ejecute nada, indicando las versiones disponibles.

## Cambiar el nombre de una columna y conservar sus datos

`cora db push` y `cora db generate` comparan nombres. Una columna con otro nombre es, para ellos, una columna
eliminada y otra añadida, y los valores se van con la antigua. Hay tres formas de conservarlos.

**Deja el nombre en la base de datos.** Dale a la columna su clave nueva y conserva el nombre antiguo en el
constructor. En la base de datos no cambia nada, así que es seguro con servidores en marcha:

```typescript
import { col, defineTable } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id: col.serial().primaryKey(),
        // `headline` in your code and the API, `title` in the database
        headline: col.text("title").notNull()
    },
    rls: "admin-only"
});
```

**Con `cora db push`, cámbialo primero en la base de datos,** y después en la tabla:

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Hazlo antes de guardar el archivo de la tabla, porque `cora dev` añade la columna nueva en cuanto la lee. El
push siguiente vuelve a escribir los índices y las políticas de la columna y no elimina datos. Si la columna
nueva ya existe, copia los valores y deja después que el push elimine la antigua:

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**Con migraciones, edita el archivo.** `cora db generate` escribe esto, y avisa de que destruye datos:

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Sustituye esa instrucción y deja el resto del archivo como está:

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

Si la instrucción tiene otras cláusulas, consérvalas en una instrucción aparte. Pon luego al día la suma de
comprobación, [como arriba](#cora-db-generate), y ejecuta `cora db migrate` antes de desplegar el servidor
nuevo. Un servidor que arranque antes añade la columna nueva, y el cambio de nombre se detiene entonces en
`already exists`. Un índice de la columna antigua se queda hasta tu próxima migración, que lo elimina.

Desde que la columna cambia de nombre en la base de datos, un servidor que siga con el código antiguo falla en
esa tabla hasta que el nuevo tome el relevo. Elige una hora tranquila, o la primera forma.

## Flujo de trabajo de producción

El flujo de trabajo seguro y revisable para producción:

```bash
# 1. Edit a table in backend/schema/
# 2. Generate the Drizzle schema
cora schema generate

# 3. Generate SQL migration files
cora db generate

# 4. Review the generated SQL in backend/drizzle/migrations/
# 5. Commit the migration to version control
git add backend/drizzle/migrations/

# 6. Apply in production
#    A database Corabase has already booted needs a baseline the first time —
#    see "Baselining a database Corabase has already booted" above.
cora db migrate
```

## Próximos pasos

- **[Generación de esquemas](/docs/cli/schema)** — El esquema de Drizzle, `cora db push` y los comandos `cora schema`
- **[Comandos de base de datos](/docs/cli/database)** — Copias de seguridad, ramas y el traslado de una base de datos
