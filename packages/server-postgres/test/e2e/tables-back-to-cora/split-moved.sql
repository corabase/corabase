--
-- PostgreSQL database dump
--



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: cora; Type: SCHEMA; Schema: -; Owner: app
--

CREATE SCHEMA cora;


ALTER SCHEMA cora OWNER TO app;

--
-- Name: corabase; Type: SCHEMA; Schema: -; Owner: app
--

CREATE SCHEMA corabase;


ALTER SCHEMA corabase OWNER TO app;

--
-- Name: rebase; Type: SCHEMA; Schema: -; Owner: app
--

CREATE SCHEMA rebase;


ALTER SCHEMA rebase OWNER TO app;

--
-- Name: SCHEMA rebase; Type: COMMENT; Schema: -; Owner: app
--

COMMENT ON SCHEMA rebase IS 'corabase:compat — the names Corabase used before 0.40, kept working: wrappers over the cora schema''s functions and views over the corabase schema''s tables. Safe to drop once nothing calls them. See https://corabase.dev/docs/upgrading/0-40/';


--
-- Name: cora_cdc_notify(); Type: FUNCTION; Schema: cora; Owner: app
--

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


ALTER FUNCTION cora.cora_cdc_notify() OWNER TO app;

--
-- Name: cora_cdc_notify_statement(); Type: FUNCTION; Schema: cora; Owner: app
--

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


ALTER FUNCTION cora.cora_cdc_notify_statement() OWNER TO app;

--
-- Name: is_anonymous(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.is_anonymous() RETURNS boolean
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(NULLIF(current_setting('app.is_anonymous', true), ''), 'false')::boolean;
$$;


ALTER FUNCTION cora.is_anonymous() OWNER TO app;

--
-- Name: jwt(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.jwt() RETURNS jsonb
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(
        NULLIF(current_setting('app.jwt', true), ''),
        '{}'
    )::jsonb;
$$;


ALTER FUNCTION cora.jwt() OWNER TO app;

--
-- Name: notify_schema_change(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.notify_schema_change() RETURNS event_trigger
    LANGUAGE plpgsql
    AS $$
            BEGIN
                PERFORM pg_notify(channel, json_build_object('tag', tg_tag, 'ts', extract(epoch from now()))::text)
                FROM unnest(ARRAY['cora_schema_changed', 'rebase_schema_changed']) AS channel;
            END;
            $$;


ALTER FUNCTION cora.notify_schema_change() OWNER TO app;

--
-- Name: roles(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.roles() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(NULLIF(current_setting('app.user_roles', true), ''), '');
$$;


ALTER FUNCTION cora.roles() OWNER TO app;

--
-- Name: set_updated_at(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], now()));
    RETURN NEW;
END;
$$;


ALTER FUNCTION cora.set_updated_at() OWNER TO app;

--
-- Name: uid(); Type: FUNCTION; Schema: cora; Owner: app
--

CREATE FUNCTION cora.uid() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$
    SELECT COALESCE(
        NULLIF(current_setting('app.uid', true), ''),
        NULLIF(current_setting('app.user_id', true), '')
    );
$$;


ALTER FUNCTION cora.uid() OWNER TO app;

--
-- Name: cora_cdc_notify(); Type: FUNCTION; Schema: rebase; Owner: app
--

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


ALTER FUNCTION rebase.cora_cdc_notify() OWNER TO app;

--
-- Name: FUNCTION cora_cdc_notify(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.cora_cdc_notify() IS 'corabase:compat fc67c8d4938dd8f1449cc0222794c647';


--
-- Name: cora_cdc_notify_statement(); Type: FUNCTION; Schema: rebase; Owner: app
--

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


ALTER FUNCTION rebase.cora_cdc_notify_statement() OWNER TO app;

--
-- Name: FUNCTION cora_cdc_notify_statement(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.cora_cdc_notify_statement() IS 'corabase:compat 059457062e705e9accc92a430c707428';


--
-- Name: is_anonymous(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.is_anonymous() RETURNS boolean
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.is_anonymous() $$;


ALTER FUNCTION rebase.is_anonymous() OWNER TO app;

--
-- Name: FUNCTION is_anonymous(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.is_anonymous() IS 'corabase:compat 5d4bf207eac01f2b289e436af00440bd';


--
-- Name: jwt(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.jwt() RETURNS jsonb
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.jwt() $$;


ALTER FUNCTION rebase.jwt() OWNER TO app;

--
-- Name: FUNCTION jwt(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.jwt() IS 'corabase:compat 43f0386d49214ea507d07e48a74650a0';


--
-- Name: notify_schema_change(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.notify_schema_change() RETURNS event_trigger
    LANGUAGE plpgsql
    AS $$
            BEGIN
                PERFORM pg_notify(channel, json_build_object('tag', tg_tag, 'ts', extract(epoch from now()))::text)
                FROM unnest(ARRAY['cora_schema_changed', 'rebase_schema_changed']) AS channel;
            END;
            $$;


ALTER FUNCTION rebase.notify_schema_change() OWNER TO app;

--
-- Name: FUNCTION notify_schema_change(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.notify_schema_change() IS 'corabase:compat 976ac0624376336bf3915b874076f909';


--
-- Name: roles(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.roles() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.roles() $$;


ALTER FUNCTION rebase.roles() OWNER TO app;

--
-- Name: FUNCTION roles(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.roles() IS 'corabase:compat e9aa1a0a74a19aecd52bdfa7fa55f102';


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], now()));
    RETURN NEW;
END;
$$;


ALTER FUNCTION rebase.set_updated_at() OWNER TO app;

--
-- Name: FUNCTION set_updated_at(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.set_updated_at() IS 'corabase:compat 16653112d2f772cc3d37af7c16641960';


--
-- Name: uid(); Type: FUNCTION; Schema: rebase; Owner: app
--

CREATE FUNCTION rebase.uid() RETURNS text
    LANGUAGE sql STABLE PARALLEL SAFE
    AS $$ SELECT cora.uid() $$;


ALTER FUNCTION rebase.uid() OWNER TO app;

--
-- Name: FUNCTION uid(); Type: COMMENT; Schema: rebase; Owner: app
--

COMMENT ON FUNCTION rebase.uid() IS 'corabase:compat 2e1f444e4d7ac0f3c7841f51a5bd767b';


SET default_table_access_method = heap;

--
-- Name: api_keys; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.api_keys (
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


ALTER TABLE corabase.api_keys OWNER TO app;

--
-- Name: api_keys; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.api_keys WITH (security_invoker='true') AS
 SELECT id,
    name,
    kind,
    key_prefix,
    key_hash,
    scopes,
    roles,
    owner_uid,
    rate_limit,
    created_by,
    created_at,
    updated_at,
    last_used_at,
    expires_at,
    revoked_at
   FROM corabase.api_keys;


ALTER VIEW cora.api_keys OWNER TO app;

--
-- Name: VIEW api_keys; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.api_keys IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: app_config; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.app_config (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.app_config OWNER TO app;

--
-- Name: app_config; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.app_config WITH (security_invoker='true') AS
 SELECT key,
    value,
    updated_at
   FROM corabase.app_config;


ALTER VIEW cora.app_config OWNER TO app;

--
-- Name: VIEW app_config; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.app_config IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: cron_jobs; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.cron_jobs (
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


ALTER TABLE corabase.cron_jobs OWNER TO app;

--
-- Name: cron_jobs; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.cron_jobs WITH (security_invoker='true') AS
 SELECT id,
    name,
    schedule,
    timezone,
    kind,
    config,
    enabled,
    created_at,
    updated_at
   FROM corabase.cron_jobs;


ALTER VIEW cora.cron_jobs OWNER TO app;

--
-- Name: VIEW cron_jobs; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.cron_jobs IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: magic_link_tokens; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.magic_link_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.magic_link_tokens OWNER TO app;

--
-- Name: magic_link_tokens; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.magic_link_tokens WITH (security_invoker='true') AS
 SELECT id,
    uid,
    token_hash,
    expires_at,
    used_at,
    created_at
   FROM corabase.magic_link_tokens;


ALTER VIEW cora.magic_link_tokens OWNER TO app;

--
-- Name: VIEW magic_link_tokens; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.magic_link_tokens IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: metric_samples; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.metric_samples (
    at timestamp with time zone NOT NULL,
    series text NOT NULL,
    instance text NOT NULL,
    value double precision NOT NULL
);


ALTER TABLE corabase.metric_samples OWNER TO app;

--
-- Name: metric_samples; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.metric_samples WITH (security_invoker='true') AS
 SELECT at,
    series,
    instance,
    value
   FROM corabase.metric_samples;


ALTER VIEW cora.metric_samples OWNER TO app;

--
-- Name: VIEW metric_samples; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.metric_samples IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: mfa_challenges; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.mfa_challenges (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    factor_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    verified_at timestamp with time zone,
    ip_address text,
    attempts integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


ALTER TABLE corabase.mfa_challenges OWNER TO app;

--
-- Name: mfa_challenges; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.mfa_challenges WITH (security_invoker='true') AS
 SELECT id,
    factor_id,
    created_at,
    verified_at,
    ip_address,
    attempts,
    expires_at
   FROM corabase.mfa_challenges;


ALTER VIEW cora.mfa_challenges OWNER TO app;

--
-- Name: VIEW mfa_challenges; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.mfa_challenges IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: mfa_factors; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.mfa_factors (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
    factor_type text DEFAULT 'totp'::text NOT NULL,
    secret_encrypted text NOT NULL,
    friendly_name text,
    verified boolean DEFAULT false,
    last_used_counter bigint,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.mfa_factors OWNER TO app;

--
-- Name: mfa_factors; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.mfa_factors WITH (security_invoker='true') AS
 SELECT id,
    uid,
    factor_type,
    secret_encrypted,
    friendly_name,
    verified,
    last_used_counter,
    created_at,
    updated_at
   FROM corabase.mfa_factors;


ALTER VIEW cora.mfa_factors OWNER TO app;

--
-- Name: VIEW mfa_factors; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.mfa_factors IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: notes; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.notes (
    id integer NOT NULL,
    owner_id text NOT NULL,
    body text NOT NULL
);


ALTER TABLE corabase.notes OWNER TO app;

--
-- Name: notes; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.notes WITH (security_invoker='true') AS
 SELECT id,
    owner_id,
    body
   FROM corabase.notes;


ALTER VIEW cora.notes OWNER TO app;

--
-- Name: VIEW notes; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.notes IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: password_reset_tokens; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.password_reset_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.password_reset_tokens OWNER TO app;

--
-- Name: password_reset_tokens; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.password_reset_tokens WITH (security_invoker='true') AS
 SELECT id,
    uid,
    token_hash,
    expires_at,
    used_at,
    created_at
   FROM corabase.password_reset_tokens;


ALTER VIEW cora.password_reset_tokens OWNER TO app;

--
-- Name: VIEW password_reset_tokens; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.password_reset_tokens IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: recovery_codes; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.recovery_codes (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
    code_hash text NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.recovery_codes OWNER TO app;

--
-- Name: recovery_codes; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.recovery_codes WITH (security_invoker='true') AS
 SELECT id,
    uid,
    code_hash,
    used_at,
    created_at
   FROM corabase.recovery_codes;


ALTER VIEW cora.recovery_codes OWNER TO app;

--
-- Name: VIEW recovery_codes; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.recovery_codes IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: refresh_tokens; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.refresh_tokens (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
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


ALTER TABLE corabase.refresh_tokens OWNER TO app;

--
-- Name: refresh_tokens; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.refresh_tokens WITH (security_invoker='true') AS
 SELECT id,
    uid,
    session_id,
    token_hash,
    expires_at,
    revoked,
    rotated_at,
    session_started_at,
    user_agent,
    ip_address,
    created_at,
    aal,
    method
   FROM corabase.refresh_tokens;


ALTER VIEW cora.refresh_tokens OWNER TO app;

--
-- Name: VIEW refresh_tokens; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.refresh_tokens IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: roles; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.roles (
    name text NOT NULL,
    description text,
    scopes text[] DEFAULT ARRAY[]::text[] NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    assignable boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE corabase.roles OWNER TO app;

--
-- Name: roles; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.roles WITH (security_invoker='true') AS
 SELECT name,
    description,
    scopes,
    is_default,
    assignable,
    created_at,
    updated_at
   FROM corabase.roles;


ALTER VIEW cora.roles OWNER TO app;

--
-- Name: VIEW roles; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.roles IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: schema_meta; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.schema_meta (
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


ALTER TABLE corabase.schema_meta OWNER TO app;

--
-- Name: schema_meta; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.schema_meta WITH (security_invoker='true') AS
 SELECT key,
    value,
    updated_at
   FROM corabase.schema_meta;


ALTER VIEW cora.schema_meta OWNER TO app;

--
-- Name: VIEW schema_meta; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.schema_meta IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: storage_policies; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.storage_policies (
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


ALTER TABLE corabase.storage_policies OWNER TO app;

--
-- Name: storage_policies; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.storage_policies WITH (security_invoker='true') AS
 SELECT id,
    bucket,
    name,
    path_pattern,
    operations,
    rule,
    enabled,
    priority,
    created_at,
    updated_at
   FROM corabase.storage_policies;


ALTER VIEW cora.storage_policies OWNER TO app;

--
-- Name: VIEW storage_policies; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.storage_policies IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: table_meta; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.table_meta (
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


ALTER TABLE corabase.table_meta OWNER TO app;

--
-- Name: table_meta; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.table_meta WITH (security_invoker='true') AS
 SELECT schema_name,
    table_name,
    slug,
    exposed,
    description,
    soft_delete_column,
    history_enabled,
    tenant_column,
    tenant_source,
    tenant_bypass_roles,
    search_config,
    column_access,
    column_storage,
    private_columns,
    readonly_columns,
    updated_at
   FROM corabase.table_meta;


ALTER VIEW cora.table_meta OWNER TO app;

--
-- Name: VIEW table_meta; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.table_meta IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: ui_preferences; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.ui_preferences (
    scope text NOT NULL,
    owner text DEFAULT ''::text NOT NULL,
    table_slug text NOT NULL,
    preferences jsonb NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ui_preferences_scope_check CHECK ((scope = ANY (ARRAY['workspace'::text, 'user'::text])))
);


ALTER TABLE corabase.ui_preferences OWNER TO app;

--
-- Name: ui_preferences; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.ui_preferences WITH (security_invoker='true') AS
 SELECT scope,
    owner,
    table_slug,
    preferences,
    updated_by,
    updated_at
   FROM corabase.ui_preferences;


ALTER VIEW cora.ui_preferences OWNER TO app;

--
-- Name: VIEW ui_preferences; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.ui_preferences IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: user_identities; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.user_identities (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    uid uuid NOT NULL,
    provider text NOT NULL,
    provider_id text NOT NULL,
    profile_data jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


ALTER TABLE corabase.user_identities OWNER TO app;

--
-- Name: user_identities; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.user_identities WITH (security_invoker='true') AS
 SELECT id,
    uid,
    provider,
    provider_id,
    profile_data,
    created_at,
    updated_at
   FROM corabase.user_identities;


ALTER VIEW cora.user_identities OWNER TO app;

--
-- Name: VIEW user_identities; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.user_identities IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: users; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    display_name text,
    roles text[] DEFAULT '{}'::text[] NOT NULL,
    password_hash text,
    email_verified boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    photo_url text,
    email_verification_token text,
    email_verification_sent_at timestamp with time zone,
    is_anonymous boolean DEFAULT false NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    tokens_valid_after timestamp with time zone,
    disabled_at timestamp with time zone,
    pending_email text,
    email_change_token text,
    email_change_sent_at timestamp with time zone
);


ALTER TABLE corabase.users OWNER TO app;

--
-- Name: users; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.users WITH (security_invoker='true') AS
 SELECT id,
    email,
    display_name,
    roles,
    password_hash,
    email_verified,
    created_at,
    updated_at,
    photo_url,
    email_verification_token,
    email_verification_sent_at,
    is_anonymous,
    metadata,
    tokens_valid_after,
    disabled_at,
    pending_email,
    email_change_token,
    email_change_sent_at
   FROM corabase.users;


ALTER VIEW cora.users OWNER TO app;

--
-- Name: VIEW users; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.users IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: webhooks; Type: TABLE; Schema: corabase; Owner: app
--

CREATE TABLE corabase.webhooks (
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


ALTER TABLE corabase.webhooks OWNER TO app;

--
-- Name: webhooks; Type: VIEW; Schema: cora; Owner: app
--

CREATE VIEW cora.webhooks WITH (security_invoker='true') AS
 SELECT id,
    name,
    table_slug,
    events,
    url,
    secret,
    headers,
    enabled,
    created_at,
    updated_at
   FROM corabase.webhooks;


ALTER VIEW cora.webhooks OWNER TO app;

--
-- Name: VIEW webhooks; Type: COMMENT; Schema: cora; Owner: app
--

COMMENT ON VIEW cora.webhooks IS 'corabase:compat-table — the table is corabase.<name>; this view keeps cora.<name> reading and writing for SQL that still names it, and goes in a later release. See https://corabase.dev/docs/upgrading/0-41-to-next/';


--
-- Name: notes_id_seq; Type: SEQUENCE; Schema: corabase; Owner: app
--

CREATE SEQUENCE corabase.notes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE corabase.notes_id_seq OWNER TO app;

--
-- Name: notes_id_seq; Type: SEQUENCE OWNED BY; Schema: corabase; Owner: app
--

ALTER SEQUENCE corabase.notes_id_seq OWNED BY corabase.notes.id;


--
-- Name: posts; Type: TABLE; Schema: public; Owner: app
--

CREATE TABLE public.posts (
    id integer NOT NULL,
    title text NOT NULL
);


ALTER TABLE public.posts OWNER TO app;

--
-- Name: posts_id_seq; Type: SEQUENCE; Schema: public; Owner: app
--

CREATE SEQUENCE public.posts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE public.posts_id_seq OWNER TO app;

--
-- Name: posts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: app
--

ALTER SEQUENCE public.posts_id_seq OWNED BY public.posts.id;


--
-- Name: schema_meta; Type: VIEW; Schema: rebase; Owner: app
--

CREATE VIEW rebase.schema_meta WITH (security_invoker='true') AS
 SELECT key,
    value,
    updated_at
   FROM corabase.schema_meta;


ALTER VIEW rebase.schema_meta OWNER TO app;

--
-- Name: notes id; Type: DEFAULT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.notes ALTER COLUMN id SET DEFAULT nextval('corabase.notes_id_seq'::regclass);


--
-- Name: posts id; Type: DEFAULT; Schema: public; Owner: app
--

ALTER TABLE ONLY public.posts ALTER COLUMN id SET DEFAULT nextval('public.posts_id_seq'::regclass);


--
-- Data for Name: api_keys; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: app_config; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: cron_jobs; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: magic_link_tokens; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: metric_samples; Type: TABLE DATA; Schema: corabase; Owner: app
--

INSERT INTO corabase.metric_samples VALUES ('2026-12-06 12:36:00+01', 'memory_bytes', 'pid-83319', 281378816);
INSERT INTO corabase.metric_samples VALUES ('2026-12-06 12:37:00+01', 'memory_bytes', 'pid-84534', 247152640);


--
-- Data for Name: mfa_challenges; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: mfa_factors; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: notes; Type: TABLE DATA; Schema: corabase; Owner: app
--

INSERT INTO corabase.notes VALUES (1, '479b8d2a-5580-48cd-9b1c-579a28dad477', 'written before the move back');


--
-- Data for Name: password_reset_tokens; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: recovery_codes; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: refresh_tokens; Type: TABLE DATA; Schema: corabase; Owner: app
--

INSERT INTO corabase.refresh_tokens VALUES ('dc36de59-a2bc-4997-b2c3-cef9bccb622a', '479b8d2a-5580-48cd-9b1c-579a28dad477', '9c1ec3d6-019a-4521-b35b-d64b50cafab7', 'e10b0cdcecf35bc7d6056dc318fe91bbde828aafb3f561e112625cd1f9ba47bf', '2027-01-05 12:36:59.932+01', false, NULL, '2026-12-06 12:36:59.932+01', 'curl/8.7.1', '127.0.0.1', '2026-12-06 12:36:59.933361+01', 'aal1', 'password');


--
-- Data for Name: roles; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: schema_meta; Type: TABLE DATA; Schema: corabase; Owner: app
--

INSERT INTO corabase.schema_meta VALUES ('request_roles', 'cora_user', '2026-12-06 12:36:40.215427+01');
INSERT INTO corabase.schema_meta VALUES ('table_compat_views', '["api_keys","app_config","cron_jobs","magic_link_tokens","metric_samples","mfa_challenges","mfa_factors","notes","password_reset_tokens","recovery_codes","refresh_tokens","roles","schema_meta","storage_policies","table_meta","ui_preferences","user_identities","users","webhooks"]', '2026-12-06 12:37:21.85717+01');
INSERT INTO corabase.schema_meta VALUES ('auth_schema_version', '4', '2026-12-06 12:37:22.078371+01');
INSERT INTO corabase.schema_meta VALUES ('collections_schema_version', 'v2:b7a0ebb77d9ef749', '2026-12-06 12:37:22.173904+01');


--
-- Data for Name: storage_policies; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: table_meta; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: ui_preferences; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: user_identities; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: users; Type: TABLE DATA; Schema: corabase; Owner: app
--

INSERT INTO corabase.users VALUES ('479b8d2a-5580-48cd-9b1c-579a28dad477', 'ada@example.test', NULL, '{user}', 'd2b63b10c14f7a90247408ce11e5d921290fce89c97fa273e4bbd71c7c1ff020:49d4f27babccb305704a9d106e0391f6b349a5eb3a3ab141f65c9ca16e29e3a45a41ea952843fa40cdcf905e807f66e29102c0c17c2b40310e50a72f7e2948b8', false, '2026-12-06 12:36:59.92488+01', '2026-12-06 12:36:59.929095+01', NULL, NULL, NULL, false, '{}', NULL, NULL, NULL, NULL, NULL);


--
-- Data for Name: webhooks; Type: TABLE DATA; Schema: corabase; Owner: app
--



--
-- Data for Name: posts; Type: TABLE DATA; Schema: public; Owner: app
--



--
-- Name: notes_id_seq; Type: SEQUENCE SET; Schema: corabase; Owner: app
--

SELECT pg_catalog.setval('corabase.notes_id_seq', 1, true);


--
-- Name: posts_id_seq; Type: SEQUENCE SET; Schema: public; Owner: app
--

SELECT pg_catalog.setval('public.posts_id_seq', 1, false);


--
-- Name: api_keys api_keys_key_hash_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.api_keys
    ADD CONSTRAINT api_keys_key_hash_key UNIQUE (key_hash);


--
-- Name: api_keys api_keys_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);


--
-- Name: app_config app_config_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.app_config
    ADD CONSTRAINT app_config_pkey PRIMARY KEY (key);


--
-- Name: cron_jobs cron_jobs_name_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.cron_jobs
    ADD CONSTRAINT cron_jobs_name_key UNIQUE (name);


--
-- Name: cron_jobs cron_jobs_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.cron_jobs
    ADD CONSTRAINT cron_jobs_pkey PRIMARY KEY (id);


--
-- Name: magic_link_tokens magic_link_tokens_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_pkey PRIMARY KEY (id);


--
-- Name: magic_link_tokens magic_link_tokens_token_hash_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: metric_samples metric_samples_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.metric_samples
    ADD CONSTRAINT metric_samples_pkey PRIMARY KEY (series, instance, at);


--
-- Name: mfa_challenges mfa_challenges_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.mfa_challenges
    ADD CONSTRAINT mfa_challenges_pkey PRIMARY KEY (id);


--
-- Name: mfa_factors mfa_factors_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.mfa_factors
    ADD CONSTRAINT mfa_factors_pkey PRIMARY KEY (id);


--
-- Name: notes notes_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.notes
    ADD CONSTRAINT notes_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_token_hash_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: recovery_codes recovery_codes_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.recovery_codes
    ADD CONSTRAINT recovery_codes_pkey PRIMARY KEY (id);


--
-- Name: refresh_tokens refresh_tokens_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.refresh_tokens
    ADD CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id);


--
-- Name: refresh_tokens refresh_tokens_token_hash_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.refresh_tokens
    ADD CONSTRAINT refresh_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: roles roles_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (name);


--
-- Name: schema_meta schema_meta_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.schema_meta
    ADD CONSTRAINT schema_meta_pkey PRIMARY KEY (key);


--
-- Name: storage_policies storage_policies_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.storage_policies
    ADD CONSTRAINT storage_policies_pkey PRIMARY KEY (id);


--
-- Name: table_meta table_meta_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.table_meta
    ADD CONSTRAINT table_meta_pkey PRIMARY KEY (schema_name, table_name);


--
-- Name: ui_preferences ui_preferences_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.ui_preferences
    ADD CONSTRAINT ui_preferences_pkey PRIMARY KEY (scope, owner, table_slug);


--
-- Name: user_identities user_identities_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.user_identities
    ADD CONSTRAINT user_identities_pkey PRIMARY KEY (id);


--
-- Name: user_identities user_identities_provider_provider_id_key; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.user_identities
    ADD CONSTRAINT user_identities_provider_provider_id_key UNIQUE (provider, provider_id);


--
-- Name: users users_email_length_check; Type: CHECK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE corabase.users
    ADD CONSTRAINT users_email_length_check CHECK ((length(email) <= 320)) NOT VALID;


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: webhooks webhooks_pkey; Type: CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.webhooks
    ADD CONSTRAINT webhooks_pkey PRIMARY KEY (id);


--
-- Name: posts posts_pkey; Type: CONSTRAINT; Schema: public; Owner: app
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_pkey PRIMARY KEY (id);


--
-- Name: idx_api_keys_owner; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_api_keys_owner ON corabase.api_keys USING btree (owner_uid) WHERE (owner_uid IS NOT NULL);


--
-- Name: idx_api_keys_prefix; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_api_keys_prefix ON corabase.api_keys USING btree (key_prefix);


--
-- Name: idx_magic_link_tokens_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_magic_link_tokens_user ON corabase.magic_link_tokens USING btree (uid);


--
-- Name: idx_mfa_challenges_factor; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_mfa_challenges_factor ON corabase.mfa_challenges USING btree (factor_id);


--
-- Name: idx_mfa_factors_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_mfa_factors_user ON corabase.mfa_factors USING btree (uid);


--
-- Name: idx_password_reset_tokens_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_password_reset_tokens_user ON corabase.password_reset_tokens USING btree (uid);


--
-- Name: idx_recovery_codes_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_recovery_codes_user ON corabase.recovery_codes USING btree (uid);


--
-- Name: idx_refresh_tokens_session; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_refresh_tokens_session ON corabase.refresh_tokens USING btree (session_id);


--
-- Name: idx_refresh_tokens_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_refresh_tokens_user ON corabase.refresh_tokens USING btree (uid);


--
-- Name: idx_user_identities_user; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX idx_user_identities_user ON corabase.user_identities USING btree (uid);


--
-- Name: metric_samples_series_recent; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX metric_samples_series_recent ON corabase.metric_samples USING btree (series, at DESC);


--
-- Name: users_email_change_token_idx; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX users_email_change_token_idx ON corabase.users USING btree (email_change_token) WHERE (email_change_token IS NOT NULL);


--
-- Name: users_email_lower_key; Type: INDEX; Schema: corabase; Owner: app
--

CREATE UNIQUE INDEX users_email_lower_key ON corabase.users USING btree (lower(email));


--
-- Name: users_email_verification_token_idx; Type: INDEX; Schema: corabase; Owner: app
--

CREATE INDEX users_email_verification_token_idx ON corabase.users USING btree (email_verification_token) WHERE (email_verification_token IS NOT NULL);


--
-- Name: notes cora_cdc_delete; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_delete AFTER DELETE ON corabase.notes REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: users cora_cdc_delete; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_delete AFTER DELETE ON corabase.users REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: notes cora_cdc_insert; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_insert AFTER INSERT ON corabase.notes REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: users cora_cdc_insert; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_insert AFTER INSERT ON corabase.users REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: notes cora_cdc_truncate; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON corabase.notes FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: users cora_cdc_truncate; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON corabase.users FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: notes cora_cdc_update; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_update AFTER UPDATE ON corabase.notes REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: users cora_cdc_update; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER cora_cdc_update AFTER UPDATE ON corabase.users REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: users users_updated_at_touch; Type: TRIGGER; Schema: corabase; Owner: app
--

CREATE TRIGGER users_updated_at_touch BEFORE UPDATE ON corabase.users FOR EACH ROW EXECUTE FUNCTION cora.set_updated_at('updated_at');


--
-- Name: posts cora_cdc_delete; Type: TRIGGER; Schema: public; Owner: app
--

CREATE TRIGGER cora_cdc_delete AFTER DELETE ON public.posts REFERENCING OLD TABLE AS cora_cdc_old FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: posts cora_cdc_insert; Type: TRIGGER; Schema: public; Owner: app
--

CREATE TRIGGER cora_cdc_insert AFTER INSERT ON public.posts REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: posts cora_cdc_truncate; Type: TRIGGER; Schema: public; Owner: app
--

CREATE TRIGGER cora_cdc_truncate AFTER TRUNCATE ON public.posts FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: posts cora_cdc_update; Type: TRIGGER; Schema: public; Owner: app
--

CREATE TRIGGER cora_cdc_update AFTER UPDATE ON public.posts REFERENCING NEW TABLE AS cora_cdc_new FOR EACH STATEMENT EXECUTE FUNCTION cora.cora_cdc_notify_statement('id');


--
-- Name: magic_link_tokens magic_link_tokens_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.magic_link_tokens
    ADD CONSTRAINT magic_link_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: mfa_challenges mfa_challenges_factor_id_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.mfa_challenges
    ADD CONSTRAINT mfa_challenges_factor_id_fkey FOREIGN KEY (factor_id) REFERENCES corabase.mfa_factors(id) ON DELETE CASCADE;


--
-- Name: mfa_factors mfa_factors_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.mfa_factors
    ADD CONSTRAINT mfa_factors_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: recovery_codes recovery_codes_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.recovery_codes
    ADD CONSTRAINT recovery_codes_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: refresh_tokens refresh_tokens_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.refresh_tokens
    ADD CONSTRAINT refresh_tokens_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: user_identities user_identities_uid_fkey; Type: FK CONSTRAINT; Schema: corabase; Owner: app
--

ALTER TABLE ONLY corabase.user_identities
    ADD CONSTRAINT user_identities_uid_fkey FOREIGN KEY (uid) REFERENCES corabase.users(id) ON DELETE CASCADE;


--
-- Name: notes; Type: ROW SECURITY; Schema: corabase; Owner: app
--

ALTER TABLE corabase.notes ENABLE ROW LEVEL SECURITY;

--
-- Name: notes notes_default_admin_read; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_read ON corabase.notes FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY notes_default_admin_read ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_read ON corabase.notes IS 'rebase:6617d8ad7a7ec5135d1782101a1cd62461fbd0a10337f896580e954df698abc6';


--
-- Name: notes notes_default_admin_read_ar_a30a0f27; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_read_ar_a30a0f27 ON corabase.notes FOR SELECT TO cora_admin_request USING (true);


--
-- Name: POLICY notes_default_admin_read_ar_a30a0f27 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_read_ar_a30a0f27 ON corabase.notes IS 'rebase:c2244efed26396fdd7e6576b7d2b8d873d4e9f2de811b19d0b2fd378aa4a3f29';


--
-- Name: notes notes_default_admin_write_delete; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_delete ON corabase.notes FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY notes_default_admin_write_delete ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_delete ON corabase.notes IS 'rebase:0d375d55481b1847f54342f081e4e916b1f83c112e133ff317b41dad109a7ec1';


--
-- Name: notes notes_default_admin_write_delete_ar_45e136ab; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_delete_ar_45e136ab ON corabase.notes FOR DELETE TO cora_admin_request USING (true);


--
-- Name: POLICY notes_default_admin_write_delete_ar_45e136ab ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_delete_ar_45e136ab ON corabase.notes IS 'rebase:56147bcdefc5e0ff98e811f351a11adc5909f1c3ce332c4ab34cca35ba627616';


--
-- Name: notes notes_default_admin_write_insert; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_insert ON corabase.notes FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY notes_default_admin_write_insert ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_insert ON corabase.notes IS 'rebase:417cc43b28d6f98cfbf39417d32ebef6960770b3d31c5fe2a15a6784f1a7470d';


--
-- Name: notes notes_default_admin_write_insert_ar_092129f7; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_insert_ar_092129f7 ON corabase.notes FOR INSERT TO cora_admin_request WITH CHECK (true);


--
-- Name: POLICY notes_default_admin_write_insert_ar_092129f7 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_insert_ar_092129f7 ON corabase.notes IS 'rebase:c0d225e4a1804cc64c1aeb54de7c59c5eda9a7e9374359fdc47b4ec5fedbd796';


--
-- Name: notes notes_default_admin_write_update; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_update ON corabase.notes FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY notes_default_admin_write_update ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_update ON corabase.notes IS 'rebase:6746558866b015ae40d6736d60e7d070b614699aebcfd8d1046f0daeed71520f';


--
-- Name: notes notes_default_admin_write_update_ar_153091c5; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_default_admin_write_update_ar_153091c5 ON corabase.notes FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);


--
-- Name: POLICY notes_default_admin_write_update_ar_153091c5 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_default_admin_write_update_ar_153091c5 ON corabase.notes IS 'rebase:ccfa0476f24bd7eac72fb02068cdce50d5d10a305c1abf2a72c88485fd29d8b7';


--
-- Name: notes notes_delete_05b8b31_2; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_delete_05b8b31_2 ON corabase.notes FOR DELETE USING ((owner_id = ( SELECT cora.uid() AS uid)));


--
-- Name: POLICY notes_delete_05b8b31_2 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_delete_05b8b31_2 ON corabase.notes IS 'rebase:ad709608abde93791f48355a8ea760580b682cd47e36b4acd6caf0207f6c1c62';


--
-- Name: notes notes_insert_05b8b31_0; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_insert_05b8b31_0 ON corabase.notes FOR INSERT WITH CHECK ((owner_id = ( SELECT cora.uid() AS uid)));


--
-- Name: POLICY notes_insert_05b8b31_0 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_insert_05b8b31_0 ON corabase.notes IS 'rebase:beab0321b8da33d2531b6409cda789b2a5b742fbfaacd0c2a55956029f606647';


--
-- Name: notes notes_select_2b9e688; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_select_2b9e688 ON corabase.notes FOR SELECT USING ((owner_id = ( SELECT cora.uid() AS uid)));


--
-- Name: POLICY notes_select_2b9e688 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_select_2b9e688 ON corabase.notes IS 'rebase:20c76611417612e9105237c2bd3be26a0f8dcf347477d0dd2275e2ea996ad099';


--
-- Name: notes notes_update_05b8b31_1; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY notes_update_05b8b31_1 ON corabase.notes FOR UPDATE USING ((owner_id = ( SELECT cora.uid() AS uid))) WITH CHECK ((owner_id = ( SELECT cora.uid() AS uid)));


--
-- Name: POLICY notes_update_05b8b31_1 ON notes; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY notes_update_05b8b31_1 ON corabase.notes IS 'rebase:61e960c7d41e2dd96705acee9cda169ae34bc43b905724a02b0a6cb207e6fc3c';


--
-- Name: users; Type: ROW SECURITY; Schema: corabase; Owner: app
--

ALTER TABLE corabase.users ENABLE ROW LEVEL SECURITY;

--
-- Name: users users_default_admin_read; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_default_admin_read ON corabase.users FOR SELECT USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_default_admin_read ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_default_admin_read ON corabase.users IS 'rebase:d25c4b249db380646995d8e521710da371f8d499f448491451671e8a2b14674f';


--
-- Name: users users_default_admin_write_delete; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_default_admin_write_delete ON corabase.users FOR DELETE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_default_admin_write_delete ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_default_admin_write_delete ON corabase.users IS 'rebase:523419b61f88fd6b1204e775042c1a082b4d2481fa43983d87fdf90f2d72daec';


--
-- Name: users users_default_admin_write_insert; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_default_admin_write_insert ON corabase.users FOR INSERT WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_default_admin_write_insert ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_default_admin_write_insert ON corabase.users IS 'rebase:13155ed550ac47425ee51ed8ebc401ee6f218121cc01016af7c9be839b5c5221';


--
-- Name: users users_default_admin_write_update; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_default_admin_write_update ON corabase.users FOR UPDATE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_default_admin_write_update ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_default_admin_write_update ON corabase.users IS 'rebase:b0be839e58ff269b26ba5461cccc807b89d97197d2a969fffc0843f19095851e';


--
-- Name: users users_default_self_read; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_default_self_read ON corabase.users FOR SELECT USING (((id)::text = ( SELECT cora.uid() AS uid)));


--
-- Name: POLICY users_default_self_read ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_default_self_read ON corabase.users IS 'rebase:13429cbe7b5aeae246efb84fca6820631c7a975218e9cb906196429a218956fd';


--
-- Name: users users_read_policy; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_read_policy ON corabase.users FOR SELECT USING (((cora.uid() IS NULL) OR ((id)::text = cora.uid()) OR ( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_read_policy ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_read_policy ON corabase.users IS 'rebase:93193e4e270c10a41ceea7fef57fa8147c74113306b0791fd73affdc5a55892f';


--
-- Name: users users_require_admin_write_delete; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_require_admin_write_delete ON corabase.users AS RESTRICTIVE FOR DELETE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_require_admin_write_delete ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_require_admin_write_delete ON corabase.users IS 'rebase:c1ac917cc4119a155e63714a541e649ae55cb7c3ea3e8e1c900a6d0d081c7e06';


--
-- Name: users users_require_admin_write_insert; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_require_admin_write_insert ON corabase.users AS RESTRICTIVE FOR INSERT WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_require_admin_write_insert ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_require_admin_write_insert ON corabase.users IS 'rebase:a6f5b5a4c08784ff4bb448e683e7c308e47872244b987264372e4c81cbe2c026';


--
-- Name: users users_require_admin_write_update; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_require_admin_write_update ON corabase.users AS RESTRICTIVE FOR UPDATE USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY users_require_admin_write_update ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_require_admin_write_update ON corabase.users IS 'rebase:f319b6f5b7aa32094df6d13554bd19a9f340896251edb26529ebd4c68e0f2425';


--
-- Name: users users_write_policy_delete; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_write_policy_delete ON corabase.users FOR DELETE USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY users_write_policy_delete ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_write_policy_delete ON corabase.users IS 'rebase:765a48e9830e840f3ce70c07fe215114eb73e53a8571ffd9eca8d14da840f222';


--
-- Name: users users_write_policy_insert; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_write_policy_insert ON corabase.users FOR INSERT WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY users_write_policy_insert ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_write_policy_insert ON corabase.users IS 'rebase:d99f0166884fbdf28e785174b3efcbaca235b9d15cbabb58365f171932a7a3f6';


--
-- Name: users users_write_policy_update; Type: POLICY; Schema: corabase; Owner: app
--

CREATE POLICY users_write_policy_update ON corabase.users FOR UPDATE USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY users_write_policy_update ON users; Type: COMMENT; Schema: corabase; Owner: app
--

COMMENT ON POLICY users_write_policy_update ON corabase.users IS 'rebase:6d99d66477315501add98f4250922d922693280051ffe0204dda824033c84e5a';


--
-- Name: posts; Type: ROW SECURITY; Schema: public; Owner: app
--

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

--
-- Name: posts posts_default_admin_read; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_read ON public.posts FOR SELECT TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY posts_default_admin_read ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_read ON public.posts IS 'rebase:350c068277704b4ead173f5403fa4c5d131d72656f363a17360d465be1504129';


--
-- Name: posts posts_default_admin_read_ar_99f56e3b; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_read_ar_99f56e3b ON public.posts FOR SELECT TO cora_admin_request USING (true);


--
-- Name: POLICY posts_default_admin_read_ar_99f56e3b ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_read_ar_99f56e3b ON public.posts IS 'rebase:6029050ab4f3f461842453f960ff6f76bd2c1d57e615980bd45989f38c01b792';


--
-- Name: posts posts_default_admin_write_delete; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_delete ON public.posts FOR DELETE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY posts_default_admin_write_delete ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_delete ON public.posts IS 'rebase:3fb0249a15506ab0b51627169d37619da3fa966a16709b3efa972c9ad6610e0f';


--
-- Name: posts posts_default_admin_write_delete_ar_2461401c; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_delete_ar_2461401c ON public.posts FOR DELETE TO cora_admin_request USING (true);


--
-- Name: POLICY posts_default_admin_write_delete_ar_2461401c ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_delete_ar_2461401c ON public.posts IS 'rebase:949f560575ab22f6df46ed187babb0842bd74636d79d1175095ebee4d88341dc';


--
-- Name: posts posts_default_admin_write_insert; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_insert ON public.posts FOR INSERT TO cora_admin WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY posts_default_admin_write_insert ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_insert ON public.posts IS 'rebase:776fd6c9f7df8d5724b564393d0f7e07b8e741c52ed71c1f1b46c144a1ddad33';


--
-- Name: posts posts_default_admin_write_insert_ar_013fffeb; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_insert_ar_013fffeb ON public.posts FOR INSERT TO cora_admin_request WITH CHECK (true);


--
-- Name: POLICY posts_default_admin_write_insert_ar_013fffeb ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_insert_ar_013fffeb ON public.posts IS 'rebase:0b7011a55baf4e5e4c050a052dc6f7de07c451ccaaeb9ef73ae6f7621dbba797';


--
-- Name: posts posts_default_admin_write_update; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_update ON public.posts FOR UPDATE TO cora_admin USING (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])))) WITH CHECK (( SELECT ((cora.uid() IS NULL) OR (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))));


--
-- Name: POLICY posts_default_admin_write_update ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_update ON public.posts IS 'rebase:9f13f7ac3b2559e8ce2eb9d0384b192d115aa8d9fedb9f6ad55aae61f23802ce';


--
-- Name: posts posts_default_admin_write_update_ar_3d716296; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_default_admin_write_update_ar_3d716296 ON public.posts FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);


--
-- Name: POLICY posts_default_admin_write_update_ar_3d716296 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_default_admin_write_update_ar_3d716296 ON public.posts IS 'rebase:61e5fd808efc558e35511db28488ab8c258418be6be5647bb381c102f8bdbed9';


--
-- Name: posts posts_delete_3561e70_2; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_delete_3561e70_2 ON public.posts FOR DELETE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY posts_delete_3561e70_2 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_delete_3561e70_2 ON public.posts IS 'rebase:8cfc356d46a883bf31a20bf698eb0c26c23472a594d9cab5f33eafcd2fdd92da';


--
-- Name: posts posts_delete_3561e70_2_ar_da0cd5d9; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_delete_3561e70_2_ar_da0cd5d9 ON public.posts FOR DELETE TO cora_admin_request USING (true);


--
-- Name: POLICY posts_delete_3561e70_2_ar_da0cd5d9 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_delete_3561e70_2_ar_da0cd5d9 ON public.posts IS 'rebase:f3db4c9455423b94dc1369cc464c7c08c96ab27dc5cfd5d8b7814f8899ef047a';


--
-- Name: posts posts_insert_3561e70_0; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_insert_3561e70_0 ON public.posts FOR INSERT TO cora_admin WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY posts_insert_3561e70_0 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_insert_3561e70_0 ON public.posts IS 'rebase:175b9a89b5fb31e7034b58a6f0b4c2dc8ea48cfe9fe683774a7b7644f52d56ea';


--
-- Name: posts posts_insert_3561e70_0_ar_783e895d; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_insert_3561e70_0_ar_783e895d ON public.posts FOR INSERT TO cora_admin_request WITH CHECK (true);


--
-- Name: POLICY posts_insert_3561e70_0_ar_783e895d ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_insert_3561e70_0_ar_783e895d ON public.posts IS 'rebase:07951238dbb1671ccd10504df5fe236b76ab240d335d3a9ba42670a4bfabcfd2';


--
-- Name: posts posts_select_841c287; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_select_841c287 ON public.posts FOR SELECT USING (true);


--
-- Name: POLICY posts_select_841c287 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_select_841c287 ON public.posts IS 'rebase:80cbe17ddda8ff2fb9026d0a9e0d712d4629d327bdb201b26a5de084196b33f9';


--
-- Name: posts posts_update_3561e70_1; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_update_3561e70_1 ON public.posts FOR UPDATE TO cora_admin USING (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text]))) WITH CHECK (( SELECT (string_to_array(cora.roles(), ','::text) && ARRAY['admin'::text])));


--
-- Name: POLICY posts_update_3561e70_1 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_update_3561e70_1 ON public.posts IS 'rebase:ce6b978e9b4bf0f1f6c44f8e529c721a525fd47572810c21fcf8463049203c75';


--
-- Name: posts posts_update_3561e70_1_ar_6f223089; Type: POLICY; Schema: public; Owner: app
--

CREATE POLICY posts_update_3561e70_1_ar_6f223089 ON public.posts FOR UPDATE TO cora_admin_request USING (true) WITH CHECK (true);


--
-- Name: POLICY posts_update_3561e70_1_ar_6f223089 ON posts; Type: COMMENT; Schema: public; Owner: app
--

COMMENT ON POLICY posts_update_3561e70_1_ar_6f223089 ON public.posts IS 'rebase:f9a4af9017b0f469ab53474343a037702bbe44077c2b8963f3774a8fa839bded';


--
-- Name: SCHEMA cora; Type: ACL; Schema: -; Owner: app
--

GRANT USAGE ON SCHEMA cora TO cora_user;


--
-- Name: SCHEMA corabase; Type: ACL; Schema: -; Owner: app
--

GRANT USAGE ON SCHEMA corabase TO cora_user;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: pg_database_owner
--

GRANT USAGE ON SCHEMA public TO cora_user;


--
-- Name: SCHEMA rebase; Type: ACL; Schema: -; Owner: app
--

GRANT USAGE ON SCHEMA rebase TO cora_user;


--
-- Name: TABLE notes; Type: ACL; Schema: corabase; Owner: app
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE corabase.notes TO cora_user;


--
-- Name: TABLE notes; Type: ACL; Schema: cora; Owner: app
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE cora.notes TO cora_user;


--
-- Name: TABLE users; Type: ACL; Schema: corabase; Owner: app
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE corabase.users TO cora_user;


--
-- Name: TABLE users; Type: ACL; Schema: cora; Owner: app
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE cora.users TO cora_user;


--
-- Name: SEQUENCE notes_id_seq; Type: ACL; Schema: corabase; Owner: app
--

GRANT SELECT,USAGE ON SEQUENCE corabase.notes_id_seq TO cora_user;


--
-- Name: TABLE posts; Type: ACL; Schema: public; Owner: app
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.posts TO cora_user;


--
-- Name: SEQUENCE posts_id_seq; Type: ACL; Schema: public; Owner: app
--

GRANT SELECT,USAGE ON SEQUENCE public.posts_id_seq TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: cora; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA cora GRANT SELECT,USAGE ON SEQUENCES TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: cora; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA cora GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: corabase; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA corabase GRANT SELECT,USAGE ON SEQUENCES TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: corabase; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA corabase GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO cora_user;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: app
--

ALTER DEFAULT PRIVILEGES FOR ROLE app IN SCHEMA public GRANT SELECT,INSERT,DELETE,UPDATE ON TABLES TO cora_user;


--
-- PostgreSQL database dump complete
--


