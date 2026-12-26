/** The channel the server listens on (`SCHEMA_CHANGE_CHANNEL` in its `baas/catalog-ddl.ts`). */
const SCHEMA_CHANGE_CHANNEL = "cora_schema_changed";

/**
 * Tell the servers running on this database that its tables changed, so each
 * reads them again. The event trigger that says so by itself takes a superuser
 * to install, which most managed databases do not give; a NOTIFY takes nothing.
 */
export async function announceSchemaChange(
    query: (text: string, values: unknown[]) => Promise<unknown>,
    by: string
): Promise<void> {
    await query("SELECT pg_notify($1, $2)", [SCHEMA_CHANGE_CHANNEL, JSON.stringify({ tag: by, ts: Date.now() })]);
}
