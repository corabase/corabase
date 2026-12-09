-- A Corabase scaffold's database, exactly as the runtime provisions it at boot.
--
-- NOT hand-written. This is `pg_dump -s` of a database that
-- `packages/cli/templates/template/backend/schema/*` was booted against —
-- the four scaffold tables (posts, authors, tags, and the `cora.users`
-- auth table), the `posts_tags` junction the many-to-many derives, the
-- auth and internal tables boot creates, the `cora.uid()` / `cora.roles()`
-- helpers the policies call, and the request roles (`cora_user`, and the
-- `cora_admin` family admin policies are written to) with their grants. It
-- exists so `scaffold-baseline.e2e.test.ts` can assert what `rls-check` says
-- about a stock Corabase project on day one: the baseline is a product decision
-- (the scaffold's `defaultRls` grants unfiltered reads on purpose;
-- `posts` reads only published rows), and a scanner that quietly starts saying
-- something else about it — in either direction — is a regression in one of
-- the two.
--
-- To re-record after a change to the scaffold's tables or to boot-time
-- provisioning:
--
--   1. start an empty Postgres, as a role not named `rebase` (a role named
--      like a schema shadows it on `search_path`);
--   2. import the template's `backend/schema/index.ts` and boot its tables
--      with `initializeCorabaseBackend({ tables: <every exported table>,
--      defaultRls, database: createPostgresAdapter(…), auth: { jwtSecret },
--      provisionSchema: true })` (the auth table is the `defineAuthTable`
--      among them), then shut it down;
--   3. `pg_dump -s`, then drop the pg_dump preamble (comments, `SET`,
--      `set_config`, `\restrict`), the comments and blank lines between
--      statements, the `OWNER TO` lines and the `FOR ROLE <owner>` of the
--      default-privilege grants, so the file applies as whoever runs it;
--   4. write the `cora_*` (and any `rebase_*`) roles and memberships from
--      `pg_dumpall --roles-only` above it, without `GRANTED BY`.
--
-- Recorded 2026-11-12 against feat/postgres-first-baas@b61e063d4d (package version
-- 0.30.1), PostgreSQL 18.6. Against the 2026-11-11 recording the scaffold's
-- own tables, policies, functions and grants are byte-identical; the
-- additions are framework tables boot now provisions (`cora.cron_claims`,
-- `cora.cron_job_state`, `cora.cron_logs`, `cora.ui_preferences`).
-- Re-recorded 2026-11-13 against feat/postgres-first-baas@0812d4735c,
-- PostgreSQL 18.6, after the template's columns were re-spelled the Drizzle
-- way (45323f117c): the dump is byte-identical to the 2026-11-12 recording —
-- the same 20 tables, policies, functions, grants and roles.
-- Re-recorded 2026-11-22 against main@226bd6a14f, PostgreSQL 18.4, after the
-- template's users table was made to match `cora.users` as auth creates it
-- (610bdcfb07): its key is `text`, so the `uid` columns that reference it and
-- `users_default_self_read` follow. Boot also provisions the zero-code catalog
-- now (`cora.cron_jobs`, `roles`, `storage_policies`, `table_meta`,
-- `webhooks`) and, as a role that may, the DDL event trigger that reloads the
-- schema (`rebase_schema_change_ddl`). Roles unchanged.
-- Users policies re-dumped 2026-11-27 against main, PostgreSQL 18, after the
-- auth table's grants stopped being written `TO cora_admin` (auth reads and
-- writes it on the connection's own role): its policies are `TO public` and
-- have no `cora_admin_request` companions. Everything else is unchanged.
-- Re-recorded 2026-12-01 against claude/cora-schema-rename@59741b2f62 (package
-- version 0.39.0, heading for 0.40), PostgreSQL 18-alpine, for the 0.40 cora
-- rename: the schema is `cora` and the roles `cora_*` (a fresh boot creates
-- no `rebase_*` role), and boot now also makes the `rebase` compatibility
-- schema — a wrapper or copy of each `cora` function it has made by the time
-- the security posture is settled, and a `security_invoker` view
-- `rebase.schema_meta` over `cora.schema_meta`, with `cora_user` holding
-- USAGE on it. Against the codemodded file it replaces, every table,
-- function, policy (name and expression) and grant is identical; the policy
-- stamp comments (`rebase:<sha256>`) changed, because they hash the compiled
-- SQL, which now says `cora.uid()` and `TO cora_admin`.
-- Re-recorded 2026-12-08 against sweep/2026-12-08@6292bde36f (package
-- version 0.41.0), PostgreSQL 18.4, after the database objects Corabase
-- creates became `cora_*` (8fca4ae4d1): the change-capture functions are
-- `cora.cora_cdc_notify` / `cora.cora_cdc_notify_statement`, the triggers
-- `cora_cdc_insert|update|delete|truncate` with transition tables
-- `cora_cdc_new|old`, and the DDL event trigger `cora_schema_change_ddl`;
-- each function announces on the `cora_*` and the `rebase_*` channel, and
-- the compatibility schema gains `rebase.notify_schema_change()`. Every
-- table, policy (name and expression), grant and role is identical; the
-- policy stamp comments changed. rls-check reports EXPECTED_BASELINE exactly.
-- Re-recorded 2026-12-08 against sweep/2026-12-08@9b42b278c4, PostgreSQL
-- 18.4, after the touch trigger's body changed (c188d90207):
-- `cora.set_updated_at()` and its `rebase` copy write the time as
-- `to_char(now(), 'YYYY-MM-DD HH24:MI:SS.USOF')`, and the copy's compat
-- stamp follows. Nothing else differs.

-- Boot creates these; they are cluster objects, so `pg_dump` of one database
-- does not carry them.
CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE cora_admin NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE cora_admin_request NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE cora_user_admin NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
GRANT cora_admin TO cora_user_admin WITH INHERIT TRUE, SET FALSE;
GRANT cora_admin_request TO cora_user_admin WITH INHERIT TRUE, SET FALSE;
GRANT cora_user TO cora_user_admin WITH INHERIT TRUE, SET FALSE;

CREATE SCHEMA cora;
CREATE SCHEMA rebase;
COMMENT ON SCHEMA rebase IS 'corabase:compat — the names Corabase used before 0.40, kept working: wrappers over the cora schema''s functions and views over its tables. Safe to drop once nothing calls them. See https://corabase.dev/docs/upgrading/0-40/';
CREATE TYPE public.posts_status AS ENUM (
    'draft',
    'review',
    'published'
);
CREATE FUNCTION cora.cora_cdc_notify() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    rec     jsonb;
    ident   jsonb := '{}'::jsonb;
    col     text;
    payload text;
BEGIN
    -- The common key, read on its own: no other column is fetched.
    IF TG_NARGS = 1 AND TG_ARGV[0] = 'id' THEN
        BEGIN
            IF (TG_OP = 'DELETE') THEN
                ident := jsonb_build_object('id', OLD.id);
            ELSE
                ident := jsonb_build_object('id', NEW.id);
            END IF;
        EXCEPTION WHEN undefined_column THEN
            ident := '{}'::jsonb;
        END;
    END IF;

    IF ident = '{}'::jsonb THEN
        -- The tuple is read here and never leaves this function: only the
        -- identity below is put on the channel.
        IF (TG_OP = 'DELETE') THEN
            rec := to_jsonb(OLD);
        ELSE
            rec := to_jsonb(NEW);
        END IF;

        FOR n IN 0 .. TG_NARGS - 1 LOOP
            col := TG_ARGV[n];
            IF rec ? col THEN
                ident := ident || jsonb_build_object(col, rec -> col);
            END IF;
        END LOOP;

        IF ident = '{}'::jsonb THEN
            SELECT coalesce(jsonb_object_agg(a.attname, rec -> a.attname), '{}'::jsonb) INTO ident
            FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
            WHERE i.indrelid = TG_RELID AND i.indisprimary;
        END IF;

        IF ident = '{}'::jsonb AND rec ? 'id' THEN
            ident := jsonb_build_object('id', rec -> 'id');
        END IF;
    END IF;

    payload := json_build_object(
        'schema', TG_TABLE_SCHEMA,
        'table',  TG_TABLE_NAME,
        'op',     TG_OP,
        'row',    ident
    )::text;

    -- Never let CDC abort the write: a key too large to notify is sent as no
    -- key, which the consumer treats as a change to the whole collection.
    IF (octet_length(payload) > 7900) THEN
        payload := json_build_object(
            'schema',    TG_TABLE_SCHEMA,
            'table',     TG_TABLE_NAME,
            'op',        TG_OP,
            'row',       '{}'::jsonb,
            'truncated', true
        )::text;
    END IF;

    PERFORM pg_notify(notify_to, payload) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
    RETURN NULL;
END;
$$;
CREATE FUNCTION cora.cora_cdc_notify_statement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    -- One row per notification until then: see CDC_ROW_COMPAT_MS in trigger-cdc.ts.
    compat_until CONSTANT timestamptz := '-infinity';
    head    text;
    cols    text[];
    collist text;
    n       bigint;
    one     text;
    budget  bigint;
    chunks  text[];
    chunk   text;
    payload text;
BEGIN
    head := format('{"schema":%s,"table":%s,"op":%s', to_json(TG_TABLE_SCHEMA::text), to_json(TG_TABLE_NAME::text), to_json(TG_OP::text));
    IF TG_OP = 'TRUNCATE' THEN
        PERFORM pg_notify(notify_to, head || '}') FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
        RETURN NULL;
    END IF;

    IF TG_NARGS = 1 AND TG_ARGV[0] = 'id' THEN
        BEGIN
            -- None, one, or more (no further), and the one named as the row trigger names it.
            IF TG_OP = 'DELETE' THEN
                SELECT count(*), max(json_build_object('id', t.id)::text) INTO n, one FROM (SELECT id FROM cora_cdc_old LIMIT 2) t;
            ELSE
                SELECT count(*), max(json_build_object('id', t.id)::text) INTO n, one FROM (SELECT id FROM cora_cdc_new LIMIT 2) t;
            END IF;
            IF n = 0 THEN
                RETURN NULL;
            END IF;
            IF n = 1 THEN
                payload := head || ',"row":' || one || '}';
                -- A key too large to notify is sent as no key: never let CDC abort the write.
                PERFORM pg_notify(notify_to, CASE WHEN octet_length(payload) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE payload END) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
                RETURN NULL;
            END IF;
            IF now() < compat_until THEN
                IF TG_OP = 'DELETE' THEN
                    PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
                       FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || ',"row":' || json_build_object('id', t.id)::text || '}' AS p FROM cora_cdc_old t) s;
                ELSE
                    PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
                       FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || ',"row":' || json_build_object('id', t.id)::text || '}' AS p FROM cora_cdc_new t) s;
                END IF;
                RETURN NULL;
            END IF;
            budget := greatest(7900 - octet_length(head) - 25 - 64, 64);
            IF TG_OP = 'DELETE' THEN
                chunks := ARRAY(SELECT string_agg(k, ',') AS keys
                   FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / budget AS c
                           FROM (SELECT to_json(t.id)::text AS k FROM cora_cdc_old t) s) s
                  GROUP BY c);
            ELSE
                chunks := ARRAY(SELECT string_agg(k, ',') AS keys
                   FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / budget AS c
                           FROM (SELECT to_json(t.id)::text AS k FROM cora_cdc_new t) s) s
                  GROUP BY c);
            END IF;
            cols := ARRAY['id'];
        EXCEPTION WHEN undefined_column THEN
            -- `id` is gone since the trigger was attached: named below like any other key.
            cols := NULL;
        END;
    END IF;

    IF cols IS NULL THEN
        IF TG_OP = 'DELETE' THEN
            SELECT count(*) INTO n FROM (SELECT FROM cora_cdc_old LIMIT 2) s;
        ELSE
            SELECT count(*) INTO n FROM (SELECT FROM cora_cdc_new LIMIT 2) s;
        END IF;
        IF n = 0 THEN
            RETURN NULL;
        END IF;
        cols := ARRAY(SELECT x.col FROM unnest(TG_ARGV) WITH ORDINALITY AS x(col, i)
                       WHERE EXISTS (SELECT FROM pg_attribute a
                                      WHERE a.attrelid = TG_RELID AND a.attname = x.col AND a.attnum > 0 AND NOT a.attisdropped)
                       ORDER BY x.i);
        IF cardinality(cols) = 0 THEN
            cols := ARRAY(SELECT a.attname::text FROM pg_index i
                            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                           WHERE i.indrelid = TG_RELID AND i.indisprimary
                           ORDER BY a.attnum);
        END IF;
        IF cardinality(cols) = 0 AND EXISTS (SELECT FROM pg_attribute a
                                              WHERE a.attrelid = TG_RELID AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped) THEN
            cols := ARRAY['id'];
        END IF;
        IF cardinality(cols) = 0 THEN
            -- Nothing names a row of this table: a change to all of it.
            PERFORM pg_notify(notify_to, head || ',"row":{}}') FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
            RETURN NULL;
        END IF;

        IF n = 1 OR now() < compat_until THEN
            EXECUTE format(
                'SELECT pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN %L ELSE p END)
                   FROM unnest(%L::text[]) AS notify_to, (SELECT %L || json_build_object(%s)::text || ''}'' AS p FROM %I t) s',
                head || ',"row":{},"truncated":true}', ARRAY['cora_cdc', 'rebase_cdc'], head || ',"row":',
                (SELECT string_agg(format('%L, t.%I', c, c), ', ') FROM unnest(cols) AS c),
                CASE TG_OP WHEN 'DELETE' THEN 'cora_cdc_old' ELSE 'cora_cdc_new' END);
            RETURN NULL;
        END IF;

        collist := (SELECT string_agg(format('t.%I', c), ', ') FROM unnest(cols) AS c);
        budget := greatest(7900 - octet_length(head) - octet_length(to_json(cols)::text) - 20 - 64, 64);
        EXECUTE format(
            'SELECT ARRAY(SELECT string_agg(k, '','')
                            FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / %s AS c
                                    FROM (SELECT %s AS k FROM %I t) s) s
                           GROUP BY c)',
            budget,
            CASE WHEN cardinality(cols) = 1 THEN format('to_json(%s)::text', collist)
                 ELSE format('json_build_array(%s)::text', collist) END,
            CASE TG_OP WHEN 'DELETE' THEN 'cora_cdc_old' ELSE 'cora_cdc_new' END) INTO chunks;
    END IF;

    head := head || ',"cols":' || to_json(cols)::text || ',"keys":[';
    FOREACH chunk IN ARRAY chunks LOOP
        payload := head || chunk || ']}';
        IF octet_length(payload) <= 7900 THEN
            PERFORM pg_notify(notify_to, payload) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
        ELSE
            -- A key long enough to overflow its batch: each of the batch's keys on its own.
            PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
               FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || k.value::text || ']}' AS p FROM json_array_elements(('[' || chunk || ']')::json) AS k) s;
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$;
CREATE FUNCTION cora.is_anonymous() RETURNS boolean
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(NULLIF(current_setting('app.is_anonymous', true), ''), 'false')::boolean;
$$;
CREATE FUNCTION cora.jwt() RETURNS jsonb
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(
        NULLIF(current_setting('app.jwt', true), ''),
        '{}'
    )::jsonb;
$$;
CREATE FUNCTION cora.notify_schema_change() RETURNS event_trigger
    LANGUAGE plpgsql
    AS $$
            BEGIN
                PERFORM pg_notify(channel, json_build_object('tag', tg_tag, 'ts', extract(epoch from now()))::text)
                FROM unnest(ARRAY['cora_schema_changed', 'rebase_schema_changed']) AS channel;
            END;
            $$;
CREATE FUNCTION cora.roles() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(NULLIF(current_setting('app.user_roles', true), ''), '');
$$;
CREATE FUNCTION cora.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], to_char(now(), 'YYYY-MM-DD HH24:MI:SS.USOF')));
    RETURN NEW;
END;
$$;
CREATE FUNCTION cora.uid() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(
        NULLIF(current_setting('app.uid', true), ''),
        NULLIF(current_setting('app.user_id', true), '')
    );
$$;
CREATE FUNCTION rebase.cora_cdc_notify() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    rec     jsonb;
    ident   jsonb := '{}'::jsonb;
    col     text;
    payload text;
BEGIN
    -- The common key, read on its own: no other column is fetched.
    IF TG_NARGS = 1 AND TG_ARGV[0] = 'id' THEN
        BEGIN
            IF (TG_OP = 'DELETE') THEN
                ident := jsonb_build_object('id', OLD.id);
            ELSE
                ident := jsonb_build_object('id', NEW.id);
            END IF;
        EXCEPTION WHEN undefined_column THEN
            ident := '{}'::jsonb;
        END;
    END IF;

    IF ident = '{}'::jsonb THEN
        -- The tuple is read here and never leaves this function: only the
        -- identity below is put on the channel.
        IF (TG_OP = 'DELETE') THEN
            rec := to_jsonb(OLD);
        ELSE
            rec := to_jsonb(NEW);
        END IF;

        FOR n IN 0 .. TG_NARGS - 1 LOOP
            col := TG_ARGV[n];
            IF rec ? col THEN
                ident := ident || jsonb_build_object(col, rec -> col);
            END IF;
        END LOOP;

        IF ident = '{}'::jsonb THEN
            SELECT coalesce(jsonb_object_agg(a.attname, rec -> a.attname), '{}'::jsonb) INTO ident
            FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
            WHERE i.indrelid = TG_RELID AND i.indisprimary;
        END IF;

        IF ident = '{}'::jsonb AND rec ? 'id' THEN
            ident := jsonb_build_object('id', rec -> 'id');
        END IF;
    END IF;

    payload := json_build_object(
        'schema', TG_TABLE_SCHEMA,
        'table',  TG_TABLE_NAME,
        'op',     TG_OP,
        'row',    ident
    )::text;

    -- Never let CDC abort the write: a key too large to notify is sent as no
    -- key, which the consumer treats as a change to the whole collection.
    IF (octet_length(payload) > 7900) THEN
        payload := json_build_object(
            'schema',    TG_TABLE_SCHEMA,
            'table',     TG_TABLE_NAME,
            'op',        TG_OP,
            'row',       '{}'::jsonb,
            'truncated', true
        )::text;
    END IF;

    PERFORM pg_notify(notify_to, payload) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
    RETURN NULL;
END;
$$;
COMMENT ON FUNCTION rebase.cora_cdc_notify() IS 'corabase:compat fc67c8d4938dd8f1449cc0222794c647';
CREATE FUNCTION rebase.cora_cdc_notify_statement() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    -- One row per notification until then: see CDC_ROW_COMPAT_MS in trigger-cdc.ts.
    compat_until CONSTANT timestamptz := '-infinity';
    head    text;
    cols    text[];
    collist text;
    n       bigint;
    one     text;
    budget  bigint;
    chunks  text[];
    chunk   text;
    payload text;
BEGIN
    head := format('{"schema":%s,"table":%s,"op":%s', to_json(TG_TABLE_SCHEMA::text), to_json(TG_TABLE_NAME::text), to_json(TG_OP::text));
    IF TG_OP = 'TRUNCATE' THEN
        PERFORM pg_notify(notify_to, head || '}') FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
        RETURN NULL;
    END IF;

    IF TG_NARGS = 1 AND TG_ARGV[0] = 'id' THEN
        BEGIN
            -- None, one, or more (no further), and the one named as the row trigger names it.
            IF TG_OP = 'DELETE' THEN
                SELECT count(*), max(json_build_object('id', t.id)::text) INTO n, one FROM (SELECT id FROM cora_cdc_old LIMIT 2) t;
            ELSE
                SELECT count(*), max(json_build_object('id', t.id)::text) INTO n, one FROM (SELECT id FROM cora_cdc_new LIMIT 2) t;
            END IF;
            IF n = 0 THEN
                RETURN NULL;
            END IF;
            IF n = 1 THEN
                payload := head || ',"row":' || one || '}';
                -- A key too large to notify is sent as no key: never let CDC abort the write.
                PERFORM pg_notify(notify_to, CASE WHEN octet_length(payload) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE payload END) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
                RETURN NULL;
            END IF;
            IF now() < compat_until THEN
                IF TG_OP = 'DELETE' THEN
                    PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
                       FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || ',"row":' || json_build_object('id', t.id)::text || '}' AS p FROM cora_cdc_old t) s;
                ELSE
                    PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
                       FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || ',"row":' || json_build_object('id', t.id)::text || '}' AS p FROM cora_cdc_new t) s;
                END IF;
                RETURN NULL;
            END IF;
            budget := greatest(7900 - octet_length(head) - 25 - 64, 64);
            IF TG_OP = 'DELETE' THEN
                chunks := ARRAY(SELECT string_agg(k, ',') AS keys
                   FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / budget AS c
                           FROM (SELECT to_json(t.id)::text AS k FROM cora_cdc_old t) s) s
                  GROUP BY c);
            ELSE
                chunks := ARRAY(SELECT string_agg(k, ',') AS keys
                   FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / budget AS c
                           FROM (SELECT to_json(t.id)::text AS k FROM cora_cdc_new t) s) s
                  GROUP BY c);
            END IF;
            cols := ARRAY['id'];
        EXCEPTION WHEN undefined_column THEN
            -- `id` is gone since the trigger was attached: named below like any other key.
            cols := NULL;
        END;
    END IF;

    IF cols IS NULL THEN
        IF TG_OP = 'DELETE' THEN
            SELECT count(*) INTO n FROM (SELECT FROM cora_cdc_old LIMIT 2) s;
        ELSE
            SELECT count(*) INTO n FROM (SELECT FROM cora_cdc_new LIMIT 2) s;
        END IF;
        IF n = 0 THEN
            RETURN NULL;
        END IF;
        cols := ARRAY(SELECT x.col FROM unnest(TG_ARGV) WITH ORDINALITY AS x(col, i)
                       WHERE EXISTS (SELECT FROM pg_attribute a
                                      WHERE a.attrelid = TG_RELID AND a.attname = x.col AND a.attnum > 0 AND NOT a.attisdropped)
                       ORDER BY x.i);
        IF cardinality(cols) = 0 THEN
            cols := ARRAY(SELECT a.attname::text FROM pg_index i
                            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                           WHERE i.indrelid = TG_RELID AND i.indisprimary
                           ORDER BY a.attnum);
        END IF;
        IF cardinality(cols) = 0 AND EXISTS (SELECT FROM pg_attribute a
                                              WHERE a.attrelid = TG_RELID AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped) THEN
            cols := ARRAY['id'];
        END IF;
        IF cardinality(cols) = 0 THEN
            -- Nothing names a row of this table: a change to all of it.
            PERFORM pg_notify(notify_to, head || ',"row":{}}') FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
            RETURN NULL;
        END IF;

        IF n = 1 OR now() < compat_until THEN
            EXECUTE format(
                'SELECT pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN %L ELSE p END)
                   FROM unnest(%L::text[]) AS notify_to, (SELECT %L || json_build_object(%s)::text || ''}'' AS p FROM %I t) s',
                head || ',"row":{},"truncated":true}', ARRAY['cora_cdc', 'rebase_cdc'], head || ',"row":',
                (SELECT string_agg(format('%L, t.%I', c, c), ', ') FROM unnest(cols) AS c),
                CASE TG_OP WHEN 'DELETE' THEN 'cora_cdc_old' ELSE 'cora_cdc_new' END);
            RETURN NULL;
        END IF;

        collist := (SELECT string_agg(format('t.%I', c), ', ') FROM unnest(cols) AS c);
        budget := greatest(7900 - octet_length(head) - octet_length(to_json(cols)::text) - 20 - 64, 64);
        EXECUTE format(
            'SELECT ARRAY(SELECT string_agg(k, '','')
                            FROM (SELECT k, (sum(octet_length(k) + 1) OVER (ROWS UNBOUNDED PRECEDING) - 1) / %s AS c
                                    FROM (SELECT %s AS k FROM %I t) s) s
                           GROUP BY c)',
            budget,
            CASE WHEN cardinality(cols) = 1 THEN format('to_json(%s)::text', collist)
                 ELSE format('json_build_array(%s)::text', collist) END,
            CASE TG_OP WHEN 'DELETE' THEN 'cora_cdc_old' ELSE 'cora_cdc_new' END) INTO chunks;
    END IF;

    head := head || ',"cols":' || to_json(cols)::text || ',"keys":[';
    FOREACH chunk IN ARRAY chunks LOOP
        payload := head || chunk || ']}';
        IF octet_length(payload) <= 7900 THEN
            PERFORM pg_notify(notify_to, payload) FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to;
        ELSE
            -- A key long enough to overflow its batch: each of the batch's keys on its own.
            PERFORM pg_notify(notify_to, CASE WHEN octet_length(p) > 7900 THEN head || ',"row":{},"truncated":true}' ELSE p END)
               FROM unnest(ARRAY['cora_cdc', 'rebase_cdc']) AS notify_to, (SELECT head || k.value::text || ']}' AS p FROM json_array_elements(('[' || chunk || ']')::json) AS k) s;
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$;
COMMENT ON FUNCTION rebase.cora_cdc_notify_statement() IS 'corabase:compat 059457062e705e9accc92a430c707428';
CREATE FUNCTION rebase.is_anonymous() RETURNS boolean
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.is_anonymous() $$;
COMMENT ON FUNCTION rebase.is_anonymous() IS 'corabase:compat 5d4bf207eac01f2b289e436af00440bd';
CREATE FUNCTION rebase.jwt() RETURNS jsonb
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.jwt() $$;
COMMENT ON FUNCTION rebase.jwt() IS 'corabase:compat 43f0386d49214ea507d07e48a74650a0';
CREATE FUNCTION rebase.notify_schema_change() RETURNS event_trigger
    LANGUAGE plpgsql
    AS $$
            BEGIN
                PERFORM pg_notify(channel, json_build_object('tag', tg_tag, 'ts', extract(epoch from now()))::text)
                FROM unnest(ARRAY['cora_schema_changed', 'rebase_schema_changed']) AS channel;
            END;
            $$;
COMMENT ON FUNCTION rebase.notify_schema_change() IS 'corabase:compat 976ac0624376336bf3915b874076f909';
CREATE FUNCTION rebase.roles() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.roles() $$;
COMMENT ON FUNCTION rebase.roles() IS 'corabase:compat e9aa1a0a74a19aecd52bdfa7fa55f102';
CREATE FUNCTION rebase.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], to_char(now(), 'YYYY-MM-DD HH24:MI:SS.USOF')));
    RETURN NEW;
END;
$$;
COMMENT ON FUNCTION rebase.set_updated_at() IS 'corabase:compat 4d001a12125a9e82b2c57a14b7ca0abb';
CREATE FUNCTION rebase.uid() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.uid() $$;
COMMENT ON FUNCTION rebase.uid() IS 'corabase:compat 2e1f444e4d7ac0f3c7841f51a5bd767b';
CREATE TABLE cora.api_keys (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    name text NOT NULL,
    kind text DEFAULT 'service'::text NOT NULL,
    key_prefix text NOT NULL,
    key_hash text NOT NULL,
    scopes jsonb,
    roles jsonb DEFAULT '[]'::jsonb NOT NULL,
    owner_uid text,
    rate_limit integer,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone
);
CREATE TABLE cora.app_config (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.cron_claims (
    job_id text NOT NULL,
    slot timestamp with time zone NOT NULL,
    claimed_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.cron_job_state (
    job_id text NOT NULL,
    enabled boolean,
    updated_at timestamp with time zone,
    updated_by text,
    running_until timestamp with time zone,
    running_by text,
    total_runs bigint DEFAULT 0 NOT NULL,
    total_failures bigint DEFAULT 0 NOT NULL,
    last_run_at timestamp with time zone,
    last_duration_ms integer,
    last_success boolean,
    last_error text
);
CREATE TABLE cora.cron_jobs (
    id text NOT NULL,
    name text NOT NULL,
    schedule text NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    kind text NOT NULL,
    config jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cron_jobs_kind_check CHECK ((kind = ANY (ARRAY['http'::text, 'sql'::text])))
);
CREATE TABLE cora.cron_logs (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    job_id text NOT NULL,
    started_at timestamp with time zone NOT NULL,
    finished_at timestamp with time zone NOT NULL,
    duration_ms integer NOT NULL,
    success boolean DEFAULT true NOT NULL,
    error text,
    result jsonb,
    logs jsonb,
    manual boolean DEFAULT false NOT NULL,
    counted boolean
);
CREATE TABLE cora.magic_link_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.metric_samples (
    at timestamp with time zone NOT NULL,
    series text NOT NULL,
    instance text NOT NULL,
    value double precision NOT NULL
);
CREATE TABLE cora.mfa_challenges (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    factor_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    verified_at timestamp with time zone,
    ip_address text,
    attempts integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL
);
CREATE TABLE cora.mfa_factors (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    factor_type text DEFAULT 'totp'::text NOT NULL,
    secret_encrypted text NOT NULL,
    friendly_name text,
    verified boolean DEFAULT false,
    last_used_counter bigint,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.password_reset_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.recovery_codes (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    code_hash text NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.refresh_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    session_id text DEFAULT (gen_random_uuid())::text NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    rotated_at timestamp with time zone,
    session_started_at timestamp with time zone DEFAULT now() NOT NULL,
    user_agent text,
    ip_address text,
    created_at timestamp with time zone DEFAULT now(),
    aal text,
    method text
);
CREATE TABLE cora.roles (
    name text NOT NULL,
    description text,
    scopes text[] DEFAULT ARRAY[]::text[] NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    assignable boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.schema_meta (
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.storage_policies (
    id text NOT NULL,
    bucket text DEFAULT 'default'::text NOT NULL,
    name text NOT NULL,
    path_pattern text NOT NULL,
    operations text[] DEFAULT ARRAY['read'::text, 'write'::text, 'delete'::text, 'list'::text] NOT NULL,
    rule jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.table_meta (
    schema_name text DEFAULT 'public'::text NOT NULL,
    table_name text NOT NULL,
    slug text,
    exposed boolean DEFAULT true NOT NULL,
    description text,
    soft_delete_column text,
    history_enabled boolean DEFAULT false NOT NULL,
    tenant_column text,
    tenant_source jsonb,
    tenant_bypass_roles text[] DEFAULT ARRAY['admin'::text] NOT NULL,
    search_config jsonb,
    column_access jsonb DEFAULT '{}'::jsonb NOT NULL,
    column_storage jsonb DEFAULT '{}'::jsonb NOT NULL,
    private_columns text[] DEFAULT ARRAY[]::text[] NOT NULL,
    readonly_columns text[] DEFAULT ARRAY[]::text[] NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.ui_preferences (
    scope text NOT NULL,
    owner text DEFAULT ''::text NOT NULL,
    table_slug text NOT NULL,
    preferences jsonb NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ui_preferences_scope_check CHECK ((scope = ANY (ARRAY['workspace'::text, 'user'::text])))
);
CREATE TABLE cora.user_identities (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid text NOT NULL,
    provider text NOT NULL,
    provider_id text NOT NULL,
    profile_data jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);
CREATE TABLE cora.users (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    email text NOT NULL,
    display_name text,
    photo_url text,
    roles text[] DEFAULT '{}'::text[] NOT NULL,
    password_hash text,
    email_verified boolean DEFAULT false NOT NULL,
    email_verification_token text,
    email_verification_sent_at timestamp with time zone,
    is_anonymous boolean DEFAULT false NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    tokens_valid_after timestamp with time zone,
    disabled_at timestamp with time zone,
    pending_email text,
    email_change_token text,
    email_change_sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE cora.webhooks (
    id text NOT NULL,
    name text NOT NULL,
    table_slug text NOT NULL,
    events text[] NOT NULL,
    url text NOT NULL,
    secret text,
    headers jsonb DEFAULT '{}'::jsonb NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public.authors (
    id integer NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    picture text
);
ALTER TABLE public.authors ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.authors_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE TABLE public.posts (
    id integer NOT NULL,
    title text NOT NULL,
    content text,
    status public.posts_status,
    author_id integer
);
ALTER TABLE public.posts ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.posts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE TABLE public.posts_tags (
    post_id integer NOT NULL,
    tag_id integer NOT NULL
);
CREATE TABLE public.tags (
    id integer NOT NULL,
    name text NOT NULL
);
ALTER TABLE public.tags ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.tags_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);
CREATE VIEW rebase.schema_meta WITH (security_invoker='true') AS
 SELECT key,
    value,
    updated_at
   FROM cora.schema_meta;
ALTER TABLE ONLY cora.api_keys
    ADD CONSTRAINT api_keys_key_hash_key UNIQUE (key_hash);
ALTER TABLE ONLY cora.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.app_config
    ADD CONSTRAINT app_config_pkey PRIMARY KEY (key);
ALTER TABLE ONLY cora.cron_claims
    ADD CONSTRAINT cron_claims_pkey PRIMARY KEY (job_id, slot);
ALTER TABLE ONLY cora.cron_job_state
    ADD CONSTRAINT cron_job_state_pkey PRIMARY KEY (job_id);
ALTER TABLE ONLY cora.cron_jobs
    ADD CONSTRAINT cron_jobs_name_key UNIQUE (name);
ALTER TABLE ONLY cora.cron_jobs
    ADD CONSTRAINT cron_jobs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.cron_logs
    ADD CONSTRAINT cron_logs_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_token_hash_key UNIQUE (token_hash);
ALTER TABLE ONLY cora.metric_samples
    ADD CONSTRAINT metric_samples_pkey PRIMARY KEY (series, instance, at);
ALTER TABLE ONLY cora.mfa_challenges
    ADD CONSTRAINT mfa_challenges_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.mfa_factors
    ADD CONSTRAINT mfa_factors_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_hash_key UNIQUE (token_hash);
ALTER TABLE ONLY cora.recovery_codes
    ADD CONSTRAINT recovery_codes_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.refresh_tokens
    ADD CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.refresh_tokens
    ADD CONSTRAINT refresh_tokens_token_hash_key UNIQUE (token_hash);
ALTER TABLE ONLY cora.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (name);
ALTER TABLE ONLY cora.schema_meta
    ADD CONSTRAINT schema_meta_pkey PRIMARY KEY (key);
ALTER TABLE ONLY cora.storage_policies
    ADD CONSTRAINT storage_policies_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.table_meta
    ADD CONSTRAINT table_meta_pkey PRIMARY KEY (schema_name, table_name);
ALTER TABLE ONLY cora.ui_preferences
    ADD CONSTRAINT ui_preferences_pkey PRIMARY KEY (scope, owner, table_slug);
ALTER TABLE ONLY cora.user_identities
    ADD CONSTRAINT user_identities_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.user_identities
    ADD CONSTRAINT user_identities_provider_provider_id_key UNIQUE (provider, provider_id);
ALTER TABLE cora.users
    ADD CONSTRAINT users_email_length_check CHECK ((length(email) <= 320)) NOT VALID;
ALTER TABLE ONLY cora.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY cora.webhooks
    ADD CONSTRAINT webhooks_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.authors
    ADD CONSTRAINT authors_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.posts_tags
    ADD CONSTRAINT posts_tags_pkey PRIMARY KEY (post_id, tag_id);
ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);
CREATE INDEX idx_api_keys_owner ON cora.api_keys USING btree (owner_uid) WHERE (owner_uid IS NOT NULL);
CREATE INDEX idx_api_keys_prefix ON cora.api_keys USING btree (key_prefix);
CREATE INDEX idx_cron_logs_job ON cora.cron_logs USING btree (job_id, started_at DESC);
CREATE INDEX idx_cron_logs_started ON cora.cron_logs USING btree (started_at);
CREATE INDEX idx_cron_logs_uncounted ON cora.cron_logs USING btree (job_id, started_at DESC) WHERE (counted IS NULL);
CREATE INDEX idx_magic_link_tokens_user ON cora.magic_link_tokens USING btree (uid);
CREATE INDEX idx_mfa_challenges_factor ON cora.mfa_challenges USING btree (factor_id);
CREATE INDEX idx_mfa_factors_user ON cora.mfa_factors USING btree (uid);
CREATE INDEX idx_password_reset_tokens_user ON cora.password_reset_tokens USING btree (uid);
CREATE INDEX idx_recovery_codes_user ON cora.recovery_codes USING btree (uid);
CREATE INDEX idx_refresh_tokens_session ON cora.refresh_tokens USING btree (session_id);
CREATE INDEX idx_refresh_tokens_user ON cora.refresh_tokens USING btree (uid);
CREATE INDEX idx_user_identities_user ON cora.user_identities USING btree (uid);
CREATE INDEX metric_samples_series_recent ON cora.metric_samples USING btree (series, at DESC);
CREATE INDEX users_email_change_token_idx ON cora.users USING btree (email_change_token) WHERE (email_change_token IS NOT NULL);
CREATE UNIQUE INDEX users_email_lower_key ON cora.users USING btree (lower(email));
CREATE INDEX users_email_verification_token_idx ON cora.users USING btree (email_verification_token) WHERE (email_verification_token IS NOT NULL);
CREATE INDEX posts_author_id_ix_00ad191 ON public.posts USING btree (author_id);
CREATE INDEX posts_tags_tag_id_ix_d4456f1 ON public.posts_tags USING btree (tag_id);
CREATE TRIGGER cora_cdc_delete AFTER DELETE ON cora.users REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_insert AFTER INSERT ON cora.users REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON cora.users FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_update AFTER UPDATE ON cora.users REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER users_updated_at_touch BEFORE UPDATE ON cora.users FOR EACH ROW EXECUTE FUNCTION cora.set_updated_at('updated_at');
CREATE TRIGGER cora_cdc_delete AFTER DELETE ON public.authors REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_delete AFTER DELETE ON public.posts REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_delete AFTER DELETE ON public.posts_tags REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('post_id', 'tag_id');
CREATE TRIGGER cora_cdc_delete AFTER DELETE ON public.tags REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_insert AFTER INSERT ON public.authors REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_insert AFTER INSERT ON public.posts REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_insert AFTER INSERT ON public.posts_tags REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('post_id', 'tag_id');
CREATE TRIGGER cora_cdc_insert AFTER INSERT ON public.tags REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON public.authors FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON public.posts FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON public.posts_tags FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('post_id', 'tag_id');
CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON public.tags FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_update AFTER UPDATE ON public.authors REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_update AFTER UPDATE ON public.posts REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
CREATE TRIGGER cora_cdc_update AFTER UPDATE ON public.posts_tags REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('post_id', 'tag_id');
CREATE TRIGGER cora_cdc_update AFTER UPDATE ON public.tags REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');
ALTER TABLE ONLY cora.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.mfa_challenges
    ADD CONSTRAINT mfa_challenges_factor_id_fkey FOREIGN KEY (factor_id) REFERENCES cora.mfa_factors(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.mfa_factors
    ADD CONSTRAINT mfa_factors_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.recovery_codes
    ADD CONSTRAINT recovery_codes_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.refresh_tokens
    ADD CONSTRAINT refresh_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY cora.user_identities
    ADD CONSTRAINT user_identities_uid_fkey FOREIGN KEY (uid) REFERENCES cora.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.authors(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.posts_tags
    ADD CONSTRAINT posts_tags_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.posts_tags
    ADD CONSTRAINT posts_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;
ALTER TABLE cora.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_default_admin_read ON cora.users FOR SELECT USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_default_admin_read ON cora.users IS 'rebase:da13693cdeb09c38c231199d102b9111d89c6163773e3fe089ddddc9382a66f1';
CREATE POLICY users_default_admin_write_delete ON cora.users FOR DELETE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_default_admin_write_delete ON cora.users IS 'rebase:79d2be72285bac99669e57207e5fe76a5c746880f69486ee117b7f9a68ef9895';
CREATE POLICY users_default_admin_write_insert ON cora.users FOR INSERT WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_default_admin_write_insert ON cora.users IS 'rebase:ad367e525d3f0183b6eb360db536ae6fb76e7a72deee5699be3813ac6c43e43a';
CREATE POLICY users_default_admin_write_update ON cora.users FOR UPDATE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_default_admin_write_update ON cora.users IS 'rebase:ad047764b615ace1c7894a6496191a1d60f8116bd3d6e8fe1f0521b13fc590db';
CREATE POLICY users_default_self_read ON cora.users FOR SELECT USING ((id = ( SELECT cora.uid() AS uid)));
COMMENT ON POLICY users_default_self_read ON cora.users IS 'rebase:be829827ea794f295c3667e307b6cb0eb2d1970766720e44639e9d636094ff14';
CREATE POLICY users_delete_3561e70_2 ON cora.users FOR DELETE USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY users_delete_3561e70_2 ON cora.users IS 'rebase:e5fa8eab993198ae950ee38d60ec4e78a6ad402b8afbb6f2446c98de7a47bac3';
CREATE POLICY users_insert_3561e70_0 ON cora.users FOR INSERT WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY users_insert_3561e70_0 ON cora.users IS 'rebase:1917481542fb7b164f3132916c85fc43280e93260d08bc6502e71346f0614bbb';
CREATE POLICY users_require_admin_write_delete ON cora.users AS RESTRICTIVE FOR DELETE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_require_admin_write_delete ON cora.users IS 'rebase:712d7ab81231e82176971a7831a95edc16bae663458006be2d0c84357cb94d75';
CREATE POLICY users_require_admin_write_insert ON cora.users AS RESTRICTIVE FOR INSERT WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_require_admin_write_insert ON cora.users IS 'rebase:1cac6460599cd25b6bf49706712843dd08ff7120b822818de355d0fe564875e6';
CREATE POLICY users_require_admin_write_update ON cora.users AS RESTRICTIVE FOR UPDATE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY users_require_admin_write_update ON cora.users IS 'rebase:350ae1ddb7517f905a8dce8b60a88c2d8f785693b739b41acda8ae6cb2b5c9d2';
CREATE POLICY users_select_5f32f06 ON cora.users FOR SELECT USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY users_select_5f32f06 ON cora.users IS 'rebase:3663266458e3f28cf47b7d08b51b664b942d9f245dcc5240c11b9418afb9ab85';
CREATE POLICY users_update_3561e70_1 ON cora.users FOR UPDATE USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY users_update_3561e70_1 ON cora.users IS 'rebase:af15e2a11f6135007d32aba38f1ed6061bdba996b16294eec3813cfeec9cee6e';
ALTER TABLE public.authors ENABLE ROW LEVEL SECURITY;
CREATE POLICY authors_default_admin_read ON public.authors FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY authors_default_admin_read ON public.authors IS 'rebase:5d0358d5eee55dac47cb2d4a65c4144df73c93b20303d8d3ecb2d5f837a57572';
CREATE POLICY authors_default_admin_read_ar_58ab3697 ON public.authors FOR SELECT TO cora_admin_request USING (true);
COMMENT ON POLICY authors_default_admin_read_ar_58ab3697 ON public.authors IS 'rebase:5586e069f48e4dba9b9591a099a26536fed317aa16a26afd98b35e8f9cd08111';
CREATE POLICY authors_default_admin_write_delete ON public.authors FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY authors_default_admin_write_delete ON public.authors IS 'rebase:c010eacb4cb73f532579605500426c6301257699555921a3470f555ad83dd621';
CREATE POLICY authors_default_admin_write_delete_ar_a8ded2de ON public.authors FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY authors_default_admin_write_delete_ar_a8ded2de ON public.authors IS 'rebase:d99cdb39ffa76879e97167852ae6fa55c5246ecc7b4af06fe18e06dec40abd43';
CREATE POLICY authors_default_admin_write_insert ON public.authors FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY authors_default_admin_write_insert ON public.authors IS 'rebase:8827ddce14a3afb2416716154c1eb51a964f203f68fc2a7d52a1976b325a9cc3';
CREATE POLICY authors_default_admin_write_insert_ar_14e16377 ON public.authors FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY authors_default_admin_write_insert_ar_14e16377 ON public.authors IS 'rebase:e1f363dc7aa2ab4ede513c9747ae567ed479e2b100b325e3c1bd08b82be68f01';
CREATE POLICY authors_default_admin_write_update ON public.authors FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY authors_default_admin_write_update ON public.authors IS 'rebase:c9f59c8095d2e83a3bc781ba9f45d87a42cf54f4ce4f33f6b339b01a9ef2f389';
CREATE POLICY authors_default_admin_write_update_ar_60af55bd ON public.authors FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY authors_default_admin_write_update_ar_60af55bd ON public.authors IS 'rebase:e64d5b206d033dd7d670ffa044e4a6968ac96cd60f87389e2104ce18d9918dd1';
CREATE POLICY authors_delete_3561e70_2 ON public.authors FOR DELETE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY authors_delete_3561e70_2 ON public.authors IS 'rebase:2aded483b0917a44aca6e23502c73398f385b8d2bdbd3eba1b1750683a2bd767';
CREATE POLICY authors_delete_3561e70_2_ar_16f81a8f ON public.authors FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY authors_delete_3561e70_2_ar_16f81a8f ON public.authors IS 'rebase:290ff785099c2b60f88b0ada218359f3a7cd2eac7c513ea2d1fc92fd2957a9d3';
CREATE POLICY authors_insert_3561e70_0 ON public.authors FOR INSERT TO cora_admin WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY authors_insert_3561e70_0 ON public.authors IS 'rebase:e08ed250b497f7af90585e374c928937a55d834e559c48c62cbb9653562b9251';
CREATE POLICY authors_insert_3561e70_0_ar_95941ca6 ON public.authors FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY authors_insert_3561e70_0_ar_95941ca6 ON public.authors IS 'rebase:9de41fc65c745551b6794a3267b06e25944c5a97369e3f7097d6e65e8d3ad212';
CREATE POLICY authors_select_841c287 ON public.authors FOR SELECT USING (true);
COMMENT ON POLICY authors_select_841c287 ON public.authors IS 'rebase:62b71253c357ff82f6ac6c81bcedeb381563a53b776ff58c108aef1c6a849333';
CREATE POLICY authors_update_3561e70_1 ON public.authors FOR UPDATE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY authors_update_3561e70_1 ON public.authors IS 'rebase:d09c97bc3658e26509a4cac621cff5107e22a8a7dc147d541d1cfb64de61dc7e';
CREATE POLICY authors_update_3561e70_1_ar_d4f8a3ee ON public.authors FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY authors_update_3561e70_1_ar_d4f8a3ee ON public.authors IS 'rebase:ed21e9d5e36f2794cc3b1a2406ad07a6d292309b5cf1620362fe5e3af24c5757';
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY posts_default_admin_read ON public.posts FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_default_admin_read ON public.posts IS 'rebase:87e7e1fd4086041a6939709c7c5da0f7469fa5f8449aa45aacda68a88c4a08f0';
CREATE POLICY posts_default_admin_read_ar_99f56e3b ON public.posts FOR SELECT TO cora_admin_request USING (true);
COMMENT ON POLICY posts_default_admin_read_ar_99f56e3b ON public.posts IS 'rebase:e76b334f947151375d740c564fb61be87f53a1f648d2f60266de6b7a1da73b07';
CREATE POLICY posts_default_admin_write_delete ON public.posts FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_default_admin_write_delete ON public.posts IS 'rebase:054622817cd5fc693d29430893adff0dcb11e3712fe12ab5575e01a1c95a3ec1';
CREATE POLICY posts_default_admin_write_delete_ar_2461401c ON public.posts FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY posts_default_admin_write_delete_ar_2461401c ON public.posts IS 'rebase:e3bbf1ec3dadb826779317ced77df091f40f8604417d16faa87a609e7d73b0e6';
CREATE POLICY posts_default_admin_write_insert ON public.posts FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_default_admin_write_insert ON public.posts IS 'rebase:23d64e4f01c510561292a34e117b390153430e5cc4d2ed9946f16ac40b806a15';
CREATE POLICY posts_default_admin_write_insert_ar_013fffeb ON public.posts FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY posts_default_admin_write_insert_ar_013fffeb ON public.posts IS 'rebase:854648315756768cae0be65f70f61dd0979f6d7dbf8cd0a91101f3fb03d7c1f0';
CREATE POLICY posts_default_admin_write_update ON public.posts FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_default_admin_write_update ON public.posts IS 'rebase:277a6b4165fe7f0c4f2dd10632fe06b489fdc989b421c19baaf72f7d231a4650';
CREATE POLICY posts_default_admin_write_update_ar_3d716296 ON public.posts FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY posts_default_admin_write_update_ar_3d716296 ON public.posts IS 'rebase:456ce77e25a1fedabb197d9ab3a05fc82fc7fbe0ffeaa0c3152478e783358baa';
CREATE POLICY posts_delete_3561e70_2 ON public.posts FOR DELETE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY posts_delete_3561e70_2 ON public.posts IS 'rebase:c8b3f755c17afb7c1ddc95ac736c18ca49f1775879fc6c5107920dc89e964920';
CREATE POLICY posts_delete_3561e70_2_ar_da0cd5d9 ON public.posts FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY posts_delete_3561e70_2_ar_da0cd5d9 ON public.posts IS 'rebase:72e818d1d85f2971edd0aca459160b0a9cd0cca4938115706d87628a0684d3d0';
CREATE POLICY posts_insert_3561e70_0 ON public.posts FOR INSERT TO cora_admin WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY posts_insert_3561e70_0 ON public.posts IS 'rebase:48872a45828c0b76b5f7b0b7d330aceb383e580563f69f40383f19f4bd687efb';
CREATE POLICY posts_insert_3561e70_0_ar_783e895d ON public.posts FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY posts_insert_3561e70_0_ar_783e895d ON public.posts IS 'rebase:c80b132aa51d68ecbfa5c439fc7d19155e8caa4271cb67183aac1d645659aede';
CREATE POLICY posts_select_6264b4d ON public.posts FOR SELECT USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['editor'::text])));
COMMENT ON POLICY posts_select_6264b4d ON public.posts IS 'rebase:7cc1dfaada2cee134d4bec6a5bbe1592a2fa484e57c5d916d660a0aff893c4ae';
CREATE POLICY posts_select_f2fe10c ON public.posts FOR SELECT USING ((status = 'published'::public.posts_status));
COMMENT ON POLICY posts_select_f2fe10c ON public.posts IS 'rebase:ab23e54a59bc3c1ff94b23118f7d5626faf71a7065d7b9eacd8b9e66d33b3726';
ALTER TABLE public.posts_tags ENABLE ROW LEVEL SECURITY;
CREATE POLICY posts_tags_default_admin_read ON public.posts_tags FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_tags_default_admin_read ON public.posts_tags IS 'rebase:d070429937e5098822d06d1f5006d75d5fdeee7f3940f59f55717ae135edff83';
CREATE POLICY posts_tags_default_admin_read_ar_79398cd8 ON public.posts_tags FOR SELECT TO cora_admin_request USING (true);
COMMENT ON POLICY posts_tags_default_admin_read_ar_79398cd8 ON public.posts_tags IS 'rebase:1ed014a5ba74dce8d3aaf32b5182df2e85703ebd7a82c86728ba83c6747c984b';
CREATE POLICY posts_tags_default_admin_write_delete ON public.posts_tags FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_tags_default_admin_write_delete ON public.posts_tags IS 'rebase:766b7f5d033b407873f2936196a7e1b0464a28b1cb027d1425083804f2961583';
CREATE POLICY posts_tags_default_admin_write_delete_ar_b4d576aa ON public.posts_tags FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY posts_tags_default_admin_write_delete_ar_b4d576aa ON public.posts_tags IS 'rebase:0fd81e5fec9b4d826f1c351b8b908484feed82a8b5037e3083ee54d7ad92404c';
CREATE POLICY posts_tags_default_admin_write_insert ON public.posts_tags FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_tags_default_admin_write_insert ON public.posts_tags IS 'rebase:3b89e8e84d4ef87c8d71ce71d0254591e0153b175eddcd07a6625dbf3df0c08c';
CREATE POLICY posts_tags_default_admin_write_insert_ar_c13fc632 ON public.posts_tags FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY posts_tags_default_admin_write_insert_ar_c13fc632 ON public.posts_tags IS 'rebase:365917bf887345f2b9ee23dc3b5c18629ba67012d6dab9718b1a1c0944a9bcaa';
CREATE POLICY posts_tags_default_admin_write_update ON public.posts_tags FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY posts_tags_default_admin_write_update ON public.posts_tags IS 'rebase:71bf7e85c23940d2a72c31633b6bdfd93cd64acc4a470e7b61281ea5b63eba02';
CREATE POLICY posts_tags_default_admin_write_update_ar_a0915f75 ON public.posts_tags FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY posts_tags_default_admin_write_update_ar_a0915f75 ON public.posts_tags IS 'rebase:c4289fd73c307cdf3b4e1b5a6c82eae918eacd2b8e1df1a4783c0cc0111af832';
CREATE POLICY posts_tags_default_edge_read ON public.posts_tags FOR SELECT USING (((EXISTS ( SELECT 1
   FROM public.posts _ex0
  WHERE (_ex0.id = posts_tags.post_id))) AND (EXISTS ( SELECT 1
   FROM public.tags _ex1
  WHERE (_ex1.id = posts_tags.tag_id)))));
COMMENT ON POLICY posts_tags_default_edge_read ON public.posts_tags IS 'rebase:5e13ead17355e44dc5b81f9fec55418af69c42388c7e9ad5e87b6088891a3c94';
CREATE POLICY posts_tags_default_edge_write_delete ON public.posts_tags FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.posts _ex0
  WHERE ((_ex0.id = posts_tags.post_id) AND ( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))))));
COMMENT ON POLICY posts_tags_default_edge_write_delete ON public.posts_tags IS 'rebase:420e28089d90ea02c599b965bb3c3cd045c0ebd5ac27f8cbff770c30084ff2f9';
CREATE POLICY posts_tags_default_edge_write_insert ON public.posts_tags FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.posts _ex0
  WHERE ((_ex0.id = posts_tags.post_id) AND ( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))))));
COMMENT ON POLICY posts_tags_default_edge_write_insert ON public.posts_tags IS 'rebase:f9cf3f6f8f5ee0efb1568dd6e19c9aba1463df2c108c573cff76ebb13071fcad';
CREATE POLICY posts_tags_default_edge_write_update ON public.posts_tags FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.posts _ex0
  WHERE ((_ex0.id = posts_tags.post_id) AND ( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.posts _ex0
  WHERE ((_ex0.id = posts_tags.post_id) AND ( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))))));
COMMENT ON POLICY posts_tags_default_edge_write_update ON public.posts_tags IS 'rebase:25308198b3bd939317b7705647e1646d3ee8a1bd2311c757697e06c0286f7f6a';
CREATE POLICY posts_update_3561e70_1 ON public.posts FOR UPDATE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY posts_update_3561e70_1 ON public.posts IS 'rebase:3f73dfdc6d82dd706a98db796f1c709ce44239af9afaca2d205daea522f94ce0';
CREATE POLICY posts_update_3561e70_1_ar_6f223089 ON public.posts FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY posts_update_3561e70_1_ar_6f223089 ON public.posts IS 'rebase:688628f1b0714ba1827c28f68c6cbe89161a26b4599fb917cb2abe99f4017d84';
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
CREATE POLICY tags_default_admin_read ON public.tags FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY tags_default_admin_read ON public.tags IS 'rebase:8e13f71e560adc2cbbc900e03790a14c389017b0999d6f87d023fec13b3cfcc7';
CREATE POLICY tags_default_admin_read_ar_8bb5294e ON public.tags FOR SELECT TO cora_admin_request USING (true);
COMMENT ON POLICY tags_default_admin_read_ar_8bb5294e ON public.tags IS 'rebase:8a67e5a61fe14f07a89628f7a2182b02e47a89ccc1b62de34b38a9181f562437';
CREATE POLICY tags_default_admin_write_delete ON public.tags FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY tags_default_admin_write_delete ON public.tags IS 'rebase:30ce7d166878aa00b871c15e9901d2e12e661f042e3f5fb42ef675b8f6d3a4aa';
CREATE POLICY tags_default_admin_write_delete_ar_a9150697 ON public.tags FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY tags_default_admin_write_delete_ar_a9150697 ON public.tags IS 'rebase:c11f63e7bfb00d8a56ba11ed0d9f6a3c56082b33c5a7f556ac9eb19b681027fc';
CREATE POLICY tags_default_admin_write_insert ON public.tags FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY tags_default_admin_write_insert ON public.tags IS 'rebase:e80767eb2d09b73f619f1db25b80bb1223bb958e95c45b1c8ff1e29bdfb0bf58';
CREATE POLICY tags_default_admin_write_insert_ar_aa55f68d ON public.tags FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY tags_default_admin_write_insert_ar_aa55f68d ON public.tags IS 'rebase:0369226d3db2db9bd6feefd8f9a8bf7d4c18b82810f5dd61a6dfc570af92a109';
CREATE POLICY tags_default_admin_write_update ON public.tags FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));
COMMENT ON POLICY tags_default_admin_write_update ON public.tags IS 'rebase:f52daac06022bec38ba005d946fe6a7e02ef03de2982c4b8833c9cd234a6f29d';
CREATE POLICY tags_default_admin_write_update_ar_fcba2204 ON public.tags FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY tags_default_admin_write_update_ar_fcba2204 ON public.tags IS 'rebase:da801dd6528d2a4a859aa847a7db87e4e9f926d029472b1f3c26a21386c05b58';
CREATE POLICY tags_delete_3561e70_2 ON public.tags FOR DELETE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY tags_delete_3561e70_2 ON public.tags IS 'rebase:bce6c46ff56d48d787de1639e146c86635a2be674f491053fbd5d2127b98758c';
CREATE POLICY tags_delete_3561e70_2_ar_401cd4a9 ON public.tags FOR DELETE TO cora_admin_request USING (true);
COMMENT ON POLICY tags_delete_3561e70_2_ar_401cd4a9 ON public.tags IS 'rebase:c7d7a297626c9a34539f073492c540bde024e04bbc29a79e096ad43882603638';
CREATE POLICY tags_insert_3561e70_0 ON public.tags FOR INSERT TO cora_admin WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY tags_insert_3561e70_0 ON public.tags IS 'rebase:d1bdc750d07a9e22463e16369e2c4951d4ca5133b1e729a64ed759fea109a5bf';
CREATE POLICY tags_insert_3561e70_0_ar_e8006c2a ON public.tags FOR INSERT TO cora_admin_request WITH CHECK (true);
COMMENT ON POLICY tags_insert_3561e70_0_ar_e8006c2a ON public.tags IS 'rebase:86b32807b9bc645671b2674df59a6bd66d664b43c134989d8a37c84518677000';
CREATE POLICY tags_select_841c287 ON public.tags FOR SELECT USING (true);
COMMENT ON POLICY tags_select_841c287 ON public.tags IS 'rebase:20c6abc9a7b7495453e8d9004b3b837c4f3a1cdabe88a9cb00fd368ca89d5f90';
CREATE POLICY tags_update_3561e70_1 ON public.tags FOR UPDATE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));
COMMENT ON POLICY tags_update_3561e70_1 ON public.tags IS 'rebase:76493b75e566a536ef19a4d44c03ae8c14c917e1d214541bdc1351b757bd8709';
CREATE POLICY tags_update_3561e70_1_ar_f575070b ON public.tags FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);
COMMENT ON POLICY tags_update_3561e70_1_ar_f575070b ON public.tags IS 'rebase:f129b5896c22c45b59f64e46ae6bfe8c5dc4ed0e43955b8aeae35aebe75e431e';
GRANT USAGE ON SCHEMA cora TO cora_user;
GRANT USAGE ON SCHEMA public TO cora_user;
GRANT USAGE ON SCHEMA rebase TO cora_user;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE cora.users TO cora_user;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.authors TO cora_user;
GRANT SELECT,USAGE ON SEQUENCE public.authors_id_seq TO cora_user;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.posts TO cora_user;
GRANT SELECT,USAGE ON SEQUENCE public.posts_id_seq TO cora_user;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.posts_tags TO cora_user;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.tags TO cora_user;
GRANT SELECT,USAGE ON SEQUENCE public.tags_id_seq TO cora_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA cora GRANT SELECT,USAGE ON SEQUENCES TO cora_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA cora GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO cora_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO cora_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO cora_user;
CREATE EVENT TRIGGER cora_schema_change_ddl ON ddl_command_end
         WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'CREATE VIEW', 'DROP VIEW', 'CREATE POLICY', 'ALTER POLICY', 'DROP POLICY', 'CREATE INDEX', 'DROP INDEX', 'CREATE TYPE', 'ALTER TYPE', 'DROP TYPE')
   EXECUTE FUNCTION cora.notify_schema_change();
