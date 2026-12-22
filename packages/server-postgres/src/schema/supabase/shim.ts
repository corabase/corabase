/**
 * What a Supabase database holds before a project's first migration, so a
 * `supabase/migrations` folder can be loaded into a plain Postgres and read
 * like the database it describes.
 *
 * Only the parts migrations name: the roles, the `auth` and `storage` tables
 * and functions, the default privileges, the realtime publication. The bodies
 * answer as a signed-out caller; nothing here is ever served.
 */
import { tokenizeSql, type SqlToken } from "./sql-tokens";

const API = "anon, authenticated, service_role";

const BASE_SQL = `
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator NOLOGIN NOINHERIT;
CREATE ROLE supabase_admin NOLOGIN BYPASSRLS;
CREATE ROLE supabase_auth_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_storage_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_realtime_admin NOLOGIN NOINHERIT;
CREATE ROLE supabase_replication_admin NOLOGIN;
CREATE ROLE supabase_read_only_user NOLOGIN;
CREATE ROLE dashboard_user NOLOGIN;
CREATE ROLE pgbouncer NOLOGIN;
GRANT anon, authenticated, service_role TO authenticator;

CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA realtime;
CREATE SCHEMA vault;
CREATE SCHEMA net;
CREATE SCHEMA cron;
CREATE SCHEMA graphql;
CREATE SCHEMA graphql_public;
CREATE SCHEMA pgsodium;
CREATE SCHEMA supabase_functions;
CREATE SCHEMA supabase_migrations;
GRANT USAGE ON SCHEMA public, extensions, auth, storage, realtime TO ${API};

CREATE TABLE auth.users (
    instance_id uuid, id uuid PRIMARY KEY, aud varchar(255), role varchar(255), email varchar(255),
    encrypted_password varchar(255), email_confirmed_at timestamptz, invited_at timestamptz,
    confirmation_token varchar(255), confirmation_sent_at timestamptz, recovery_token varchar(255),
    recovery_sent_at timestamptz, email_change_token_new varchar(255), email_change varchar(255),
    email_change_sent_at timestamptz, last_sign_in_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb,
    is_super_admin boolean, created_at timestamptz, updated_at timestamptz, phone text UNIQUE, phone_confirmed_at timestamptz,
    phone_change text, phone_change_token varchar(255), phone_change_sent_at timestamptz,
    confirmed_at timestamptz GENERATED ALWAYS AS (LEAST(email_confirmed_at, phone_confirmed_at)) STORED,
    email_change_token_current varchar(255), email_change_confirm_status smallint, banned_until timestamptz,
    reauthentication_token varchar(255), reauthentication_sent_at timestamptz, is_sso_user boolean NOT NULL DEFAULT false,
    deleted_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false
);
CREATE TABLE auth.identities (
    provider_id text NOT NULL, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, identity_data jsonb NOT NULL,
    provider text NOT NULL, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz,
    email text GENERATED ALWAYS AS (lower(identity_data ->> 'email')) STORED, id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    UNIQUE (provider_id, provider)
);
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, created_at timestamptz, updated_at timestamptz, aal text, not_after timestamptz);
CREATE TABLE auth.refresh_tokens (id bigserial PRIMARY KEY, instance_id uuid, token varchar(255) UNIQUE, user_id varchar(255), revoked boolean, session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE);
CREATE TABLE auth.mfa_factors (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, status text, factor_type text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT nullif(coalesce(current_setting(''request.jwt.claim.sub'', true), (nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb ->> ''sub'')), '''')::uuid';
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT coalesce(nullif(current_setting(''request.jwt.claim.role'', true), ''''), (nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb ->> ''role''))';
CREATE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS 'SELECT coalesce(nullif(current_setting(''request.jwt.claim.email'', true), ''''), (nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb ->> ''email''))';
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT coalesce(nullif(current_setting(''request.jwt.claims'', true), ''''), ''{}'')::jsonb';

CREATE TABLE storage.buckets (
    id text PRIMARY KEY, name text NOT NULL UNIQUE, owner uuid, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
    public boolean DEFAULT false, avif_autodetection boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[], owner_id text
);
CREATE TABLE storage.objects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text REFERENCES storage.buckets(id), name text, owner uuid,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), last_accessed_at timestamptz DEFAULT now(),
    metadata jsonb, path_tokens text[] GENERATED ALWAYS AS (string_to_array(name, '/')) STORED, version text, owner_id text, user_metadata jsonb
);
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS 'SELECT (string_to_array(name, ''/''))[1 : array_length(string_to_array(name, ''/''), 1) - 1]';
CREATE FUNCTION storage.filename(name text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT split_part(name, ''/'', -1)';
CREATE FUNCTION storage.extension(name text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT split_part(name, ''.'', -1)';
CREATE FUNCTION storage.operation() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
CREATE FUNCTION storage.allow_only_operation(expected_operation text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION storage.allow_any_operation(expected_operations text[]) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO ${API};

CREATE TABLE realtime.messages (id uuid DEFAULT gen_random_uuid(), topic text NOT NULL, extension text NOT NULL, payload jsonb, event text, private boolean DEFAULT false, updated_at timestamp DEFAULT now() NOT NULL, inserted_at timestamp DEFAULT now() NOT NULL, PRIMARY KEY (id, inserted_at));
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE sql AS 'SELECT NULL';
CREATE FUNCTION realtime.broadcast_changes(topic_name text, event_name text, operation text, table_name text, table_schema text, new record, old record, level text DEFAULT 'ROW') RETURNS void LANGUAGE plpgsql AS 'BEGIN END';
CREATE PUBLICATION supabase_realtime;

CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, description text NOT NULL DEFAULT '', secret text NOT NULL DEFAULT '', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, description, NULL::text AS secret, NULL::text AS decrypted_secret, created_at, updated_at FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT NULL) RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()';
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, schedule text NOT NULL, command text NOT NULL, jobname text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(schedule text, command text) RETURNS bigint LANGUAGE sql AS 'INSERT INTO cron.job (schedule, command) VALUES ($1, $2) RETURNING jobid';
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS 'INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3) RETURNING jobid';
CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', params jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE sql AS 'SELECT 0::bigint';
CREATE FUNCTION net.http_get(url text, params jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE sql AS 'SELECT 0::bigint';
CREATE FUNCTION supabase_functions.http_request() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
`;

const DEFAULT_PRIVILEGES_SQL = (["TABLES", "FUNCTIONS", "SEQUENCES"] as const)
    .map(kind => `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${kind} TO ${API};`).join("\n");

/**
 * The SQL to run before the first migration.
 *
 * @param options.exposeNewTables `false` for a project whose `config.toml` says
 *   `auto_expose_new_tables = false`: a new table in `public` then has no
 *   privileges for the API's roles until a migration grants them.
 */
export function supabaseBaseSql(options: { exposeNewTables?: boolean } = {}): string {
    return options.exposeNewTables === false
        ? `${BASE_SQL}\nALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;`
        : `${BASE_SQL}\n${DEFAULT_PRIVILEGES_SQL}`;
}

/** The session a migration starts in, set again before each file (a dump's own `SET`s outlive it). */
export const SUPABASE_SESSION_SQL = "RESET ALL; SET search_path = \"$user\", public, extensions; SET check_function_bodies = off;";

/** A migration, ready for a Postgres without Supabase's extensions. */
export interface PreparedMigration {
    /** The same length and the same lines as the input, so an error's position still points at the file. */
    sql: string;
    /** Extensions it enables that `available` has. */
    enabled: string[];
    /** Extensions it enables that are not available: their statements are blanked. */
    missing: string[];
}

const blank = (text: string): string => text.replace(/[^\r\n]/g, " ");

/** Blank what a plain Postgres cannot run in a script, and say which extensions it asked for. */
export function prepareSupabaseMigration(sql: string, available: ReadonlySet<string>): PreparedMigration {
    // pg_dump's own psql commands, which are not SQL.
    const text = sql.replace(/^\\(?:un)?restrict\b.*$/gm, blank);
    const tokens = tokenizeSql(text);
    const enabled = new Set<string>();
    const missing = new Set<string>();
    let out = "";
    let statement: SqlToken[] = [];
    const flush = (): void => {
        const words = statement.filter(token => token.kind !== "space" && token.kind !== "comment");
        const names = words.map(token => token.name ?? token.text);
        const at = names.indexOf("extension");
        const creates = at === 1 && names[0] === "create";
        const extension = creates ? names[names[2] === "if" ? 5 : 2] : at === 2 && names[0] === "comment" ? names[3] : undefined;
        if (extension !== undefined && !available.has(extension)) {
            if (creates) missing.add(extension);
            out += blank(statement.map(token => token.text).join(""));
        } else {
            if (creates && extension !== undefined) enabled.add(extension);
            const version = creates ? words.findIndex(token => token.name === "version") : -1;
            for (const token of statement) {
                const drop = (token.name === "concurrently" && names.includes("index"))
                    || (version !== -1 && (token === words[version] || token === words[version + 1]));
                out += drop ? blank(token.text) : token.text;
            }
        }
        statement = [];
    };
    for (const token of tokens) {
        statement.push(token);
        if (token.text === ";") flush();
    }
    flush();
    return { sql: out, enabled: [...enabled], missing: [...missing] };
}
