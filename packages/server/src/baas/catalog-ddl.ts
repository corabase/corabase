import type { SQLAdmin } from "@corabase/types";
import { revokeInternalTableSql } from "@corabase/common";
import { hasInCauseChain } from "../boot/ddl-bootstrap";
import { logger } from "../utils/logger";

/** Postgres LISTEN/NOTIFY channel fired whenever DDL or catalog metadata changes. */
export const SCHEMA_CHANGE_CHANNEL = "cora_schema_changed";

/**
 * The channel before the rename to Corabase. Nothing announces on it any more;
 * the driver still listens on it, so a 0.42 instance's change mid-rollout, or a
 * `NOTIFY rebase_schema_changed` someone scripted, still reloads this one.
 * Read through 1.x.
 */
export const LEGACY_SCHEMA_CHANGE_CHANNEL = "rebase_schema_changed";

/** The DDL event trigger. */
const SCHEMA_CHANGE_EVENT_TRIGGER = "cora_schema_change_ddl";
/** Its name before the rename to Corabase: renamed in place when found. */
const LEGACY_SCHEMA_CHANGE_EVENT_TRIGGER = "rebase_schema_change_ddl";

/**
 * Provision the `cora.*` BaaS system catalog tables in PostgreSQL.
 *
 * Idempotent (`CREATE TABLE IF NOT EXISTS`): safe to run on every boot when
 * `provision` is enabled, and never alters or drops existing data.
 */
/** The zero-code catalog's tables, all in `cora`. */
const BAAS_CATALOG_TABLES = ["table_meta", "storage_policies", "webhooks", "cron_jobs", "roles"] as const;

/**
 * Whether a statement failed because a table it names is not there. The
 * SQLSTATE is on the cause: Drizzle wraps the driver's error, and a check of
 * the error itself let a backend that provisions nothing fail to start on a
 * database without these tables.
 */
export const isMissingTable = (err: unknown): boolean =>
    hasInCauseChain(err, e => e.code === "42P01" || e.code === "3F000");

/** Which of the catalog's tables the database lacks, for a backend that may not create them. */
export async function missingBaasCatalogTables(admin: SQLAdmin): Promise<string[]> {
    const rows = await admin.executeSql(
        "SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(format('cora.%I', name)) IS NULL ORDER BY name",
        { params: [[...BAAS_CATALOG_TABLES]] }
    );
    return rows.map(row => `cora.${String(row.name)}`);
}

export async function ensureBaasCatalogTables(admin: SQLAdmin): Promise<void> {
    await admin.executeSql(`CREATE SCHEMA IF NOT EXISTS "cora"`);

    await admin.executeSql(`
        CREATE TABLE IF NOT EXISTS "cora"."table_meta" (
            "schema_name" TEXT NOT NULL DEFAULT 'public',
            "table_name" TEXT NOT NULL,
            "slug" TEXT,
            "exposed" BOOLEAN NOT NULL DEFAULT true,
            "description" TEXT,
            "soft_delete_column" TEXT,
            "history_enabled" BOOLEAN NOT NULL DEFAULT false,
            "tenant_column" TEXT,
            "tenant_source" JSONB,
            "tenant_bypass_roles" TEXT[] NOT NULL DEFAULT ARRAY['admin']::text[],
            "search_config" JSONB,
            "column_access" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "column_storage" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "private_columns" TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
            "readonly_columns" TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
            "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("schema_name", "table_name")
        )
    `);

    await admin.executeSql(`
        CREATE TABLE IF NOT EXISTS "cora"."storage_policies" (
            "id" TEXT PRIMARY KEY,
            "bucket" TEXT NOT NULL DEFAULT 'default',
            "name" TEXT NOT NULL,
            "path_pattern" TEXT NOT NULL,
            "operations" TEXT[] NOT NULL DEFAULT ARRAY['read', 'write', 'delete', 'list']::text[],
            "rule" JSONB NOT NULL,
            "enabled" BOOLEAN NOT NULL DEFAULT true,
            "priority" INTEGER NOT NULL DEFAULT 0,
            "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await admin.executeSql(`
        CREATE TABLE IF NOT EXISTS "cora"."webhooks" (
            "id" TEXT PRIMARY KEY,
            "name" TEXT NOT NULL,
            "table_slug" TEXT NOT NULL,
            "events" TEXT[] NOT NULL,
            "url" TEXT NOT NULL,
            "secret" TEXT,
            "headers" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "enabled" BOOLEAN NOT NULL DEFAULT true,
            "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await admin.executeSql(`
        CREATE TABLE IF NOT EXISTS "cora"."cron_jobs" (
            "id" TEXT PRIMARY KEY,
            "name" TEXT NOT NULL UNIQUE,
            "schedule" TEXT NOT NULL,
            "timezone" TEXT NOT NULL DEFAULT 'UTC',
            "kind" TEXT NOT NULL CHECK ("kind" IN ('http', 'sql')),
            "config" JSONB NOT NULL,
            "enabled" BOOLEAN NOT NULL DEFAULT true,
            "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await admin.executeSql(`
        CREATE TABLE IF NOT EXISTS "cora"."roles" (
            "name" TEXT PRIMARY KEY,
            "description" TEXT,
            "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
            "is_default" BOOLEAN NOT NULL DEFAULT false,
            "assignable" BOOLEAN NOT NULL DEFAULT true,
            "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    // The catalog is the server's, read and written on the owner connection on
    // an admin's behalf. The driver grants `cora_user` DML across `cora`
    // (and default privileges hand it tables created later, as these are), so
    // without this any signed-in caller's SQL (`getSql`) could read the
    // webhooks and rewrite the roles and storage policies: `rls:check` called
    // all five `[critical] rls-disabled`. Revoked on every boot, as
    // `metric_samples` is, which also repairs a database provisioned before.
    // Not added to CORABASE_INTERNAL_TABLES: those names are unqualified, and
    // `roles` or `webhooks` in a project's own schema are its data.
    for (const table of BAAS_CATALOG_TABLES) {
        await admin.executeSql(revokeInternalTableSql("cora", table));
    }
}


/**
 * Best-effort installation of a PostgreSQL DDL event trigger that emits
 * `NOTIFY cora_schema_changed` whenever DDL runs (tables, columns, indexes,
 * policies). Silently skipped if the database role lacks superuser privileges
 * (e.g. managed RDS / Cloud SQL / Neon) — in those environments `/api/admin/db/*`
 * and `POST /api/admin/schema/reload` still call {@link notifySchemaChanged}
 * directly.
 */
export async function ensureSchemaChangeEventTrigger(admin: SQLAdmin): Promise<boolean> {
    try {
        await admin.executeSql(`
            CREATE OR REPLACE FUNCTION "cora"."notify_schema_change"()
            RETURNS event_trigger
            LANGUAGE plpgsql
            AS $$
            BEGIN
                PERFORM pg_notify('${SCHEMA_CHANGE_CHANNEL}', json_build_object('tag', tg_tag, 'ts', extract(epoch from now()))::text);
            END;
            $$
        `);
        await admin.executeSql(`
            DO $$
            BEGIN
                -- One trigger, under the current name: the pre-rename one is
                -- renamed, or dropped where an older instance put it back.
                IF EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = '${LEGACY_SCHEMA_CHANGE_EVENT_TRIGGER}') THEN
                    IF EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = '${SCHEMA_CHANGE_EVENT_TRIGGER}') THEN
                        DROP EVENT TRIGGER ${LEGACY_SCHEMA_CHANGE_EVENT_TRIGGER};
                    ELSE
                        ALTER EVENT TRIGGER ${LEGACY_SCHEMA_CHANGE_EVENT_TRIGGER} RENAME TO ${SCHEMA_CHANGE_EVENT_TRIGGER};
                    END IF;
                END IF;
                IF NOT EXISTS (
                    SELECT 1 FROM pg_event_trigger WHERE evtname = '${SCHEMA_CHANGE_EVENT_TRIGGER}'
                ) THEN
                    CREATE EVENT TRIGGER ${SCHEMA_CHANGE_EVENT_TRIGGER}
                    ON ddl_command_end
                    WHEN TAG IN (
                        'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE',
                        'CREATE VIEW', 'DROP VIEW',
                        'CREATE POLICY', 'ALTER POLICY', 'DROP POLICY',
                        'CREATE INDEX', 'DROP INDEX',
                        'CREATE TYPE', 'ALTER TYPE', 'DROP TYPE'
                    )
                    EXECUTE FUNCTION "cora"."notify_schema_change"();
                END IF;
            END;
            $$
        `);
        return true;
    } catch (err) {
        // 42501 = insufficient_privilege (expected on non-superuser managed PG)
        // 0A000 = feature_not_supported
        if (hasInCauseChain(err, e => e.code === "42501" || e.code === "0A000")) {
            logger.debug("Skipping DDL event trigger installation (database role lacks superuser privilege); live reload remains active via /api/admin/db/* and /api/admin/schema/reload.");
            return false;
        }
        logger.debug("Could not install DDL event trigger", {
            error: err instanceof Error ? err.message : String(err)
        });
        return false;
    }
}

/**
 * Whether a notification says the database's tables changed, and not only what
 * a catalog table holds: DDL carries the command's `tag`, a saved webhook, role
 * or job the `reason` {@link notifySchemaChanged} was given.
 */
export function announcesDdl(payload: string): boolean {
    try {
        const said: unknown = JSON.parse(payload);
        return typeof said !== "object" || said === null || !("reason" in said) || "tag" in said;
    } catch {
        return true;
    }
}

/**
 * Broadcast a schema/catalog change notification on PostgreSQL `LISTEN/NOTIFY`
 * so peer replicas reload their schema registries immediately.
 */
export async function notifySchemaChanged(admin: SQLAdmin, reason: string): Promise<void> {
    try {
        await admin.executeSql(
            `SELECT pg_notify($1, $2)`,
            { params: [SCHEMA_CHANGE_CHANNEL, JSON.stringify({ reason, ts: Date.now() })] }
        );
    } catch (err) {
        logger.debug("Failed to broadcast schema change notification", {
            reason,
            error: err instanceof Error ? err.message : String(err)
        });
    }
}
