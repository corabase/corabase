/**
 * Reading a Supabase database into a Corabase project. The command is
 * `cora migrate supabase`; this is what it runs.
 */
export { readSupabaseCatalogue, type SupabaseCatalogue } from "./catalogue";
export {
    planSupabaseMigration,
    type MigrationItem,
    type MigrationOutcome,
    type SupabaseMigration,
    type SupabaseMigrationOptions
} from "./plan";
export { prepareSupabaseMigration, supabaseBaseSql, SUPABASE_SESSION_SQL, type PreparedMigration } from "./shim";
export { mergeIndexModule } from "../introspect-db-logic";
export { redactSecrets } from "./analyse";
