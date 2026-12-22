/**
 * `@corabase/server-postgres/supabase`: what `cora migrate supabase` runs.
 *
 * An entry of its own so the package root, whose names are frozen, does not
 * carry it. It is the CLI's, and may change in any release.
 *
 * @module
 */
export {
    mergeIndexModule,
    planSupabaseMigration,
    prepareSupabaseMigration,
    readSupabaseCatalogue,
    supabaseBaseSql,
    SUPABASE_SESSION_SQL
} from "./schema/supabase";
export type {
    MigrationItem,
    MigrationOutcome,
    PreparedMigration,
    SupabaseCatalogue,
    SupabaseMigration,
    SupabaseMigrationOptions
} from "./schema/supabase";
