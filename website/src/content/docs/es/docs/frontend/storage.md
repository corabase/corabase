---
sourceHash: 3c62796b6010adc3
title: Almacenamiento y subida de archivos
sidebar_label: Almacenamiento y subida de archivos
description: Añade campos de subida de archivos a tus colecciones, gestiona archivos de forma programática y enruta subidas a diferentes backends de almacenamiento.
---

## Visión general

Corabase proporciona compatibilidad integrada para la subida de archivos en formularios de colecciones:

- Campos de subida de archivos con **arrastrar y soltar**
- **Vistas previas de imágenes** en formularios y celdas de tablas
- **Subida de múltiples archivos** mediante propiedades de tipo array
- **Filtrado por tipo MIME** y límites de tamaño
- **Nombres de archivo personalizados** mediante funciones de callback

## Campos de subida de archivos

Un campo de archivo es una columna `col.storage()`, con `.multiple()` para varios archivos. [Campos de subida de archivos](/docs/collections/file-uploads/) explica cómo declarar uno: cada opción de `storage` y cuáles de ellas aplica el servidor en lugar de solo el cargador del panel.

## Almacenamiento multibackend

Cuando tu backend tiene configurados múltiples backends de almacenamiento (por ejemplo, local + S3 + GCS), puedes enviar los archivos de cada columna a uno de ellos con `source`, la clave del bucket en `backend/resources.ts`:

```typescript
image: col.storage({
    source: "firebase",     // the bucket called "firebase"
    path: "products/{id}/",
    accept: ["image/*"],
}),
```

### Fuentes directas del frontend

Para backends de almacenamiento **directos** (por ejemplo, Firebase Storage, donde el navegador sube directamente a la nube), regístralos mediante la prop `storageSources` en `<Corabase>`:

```tsx
import type { CorabaseStorageSource } from "@corabase/app";

<Corabase
    client={corabaseClient}
    storageSources={[
        { key: "firebase", engine: "firebase", transport: "direct", source: firebaseStorageSource }
    ]}
>
    {/* your app */}
    …
</Corabase>
```

| Propiedad | Tipo | Descripción |
|-----------|------|-------------|
| `key` | `string` | Identificador único; debe coincidir con el `source` de la columna |
| `engine` | `string` | Nombre del motor de almacenamiento (por ejemplo, `"firebase"`, `"gcs"`, `"s3"`) |
| `transport` | `"server" \| "direct"` | `"server"` actúa como proxy a través del backend; `"direct"` sube desde el navegador |
| `source` | `StorageSource` | Implementación de `StorageSource` del lado del cliente (obligatorio para el transporte `"direct"`) |

El sistema resuelve automáticamente la fuente correcta para cada columna: una con `source: "firebase"` utiliza la fuente directa correspondiente, y las que no tienen `source` (o con `transport: "server"`) pasarán como proxy a través del backend de Corabase.

## Hook useStorageSource

Para operaciones de archivos programáticas fuera de los formularios de colecciones:

```typescript
import { useStorageSource } from "@corabase/app";

// Returns the default storage source
const storageSource = useStorageSource();

// Upload a file — the object is addressed by `key`
const result = await storageSource.putObject({
    file,
    key: "documents/my-file.pdf"
});

// Get a download URL
const { url } = await storageSource.getSignedUrl(result.key);
```

:::tip
`useStorageSource()` devuelve la fuente de almacenamiento **predeterminada**. En configuraciones multibackend, la resolución por propiedad se gestiona automáticamente mediante los enlaces de campos del formulario y el `StorageSourcesContext`. En la mayoría de los casos, no es necesario resolver las fuentes manualmente.
:::

## Próximos pasos

- **[Configuración del almacenamiento del backend](/docs/backend/storage)** — Configuración de S3, GCS y almacenamiento local
- **[Propiedades](/docs/collections/properties)** — Todos los tipos de propiedades, incluido el almacenamiento
