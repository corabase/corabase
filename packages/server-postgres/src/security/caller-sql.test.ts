import { describe, expect, it } from "@jest/globals";
import { assertCallerSql, maskSqlLiterals } from "./caller-sql";

const allowed = (text: string) => expect(() => assertCallerSql(text)).not.toThrow();
const refused = (text: string) => expect(() => assertCallerSql(text)).toThrow(expect.objectContaining({ code: "SQL_NOT_ALLOWED" }));

describe("assertCallerSql", () => {
    it("lets through one plain read or write", () => {
        allowed("SELECT lower(artist), count(*) FROM songs WHERE lang = $1 GROUP BY 1");
        allowed("  with t as (select 1) select * from t;  ");
        allowed("(SELECT 1) UNION (SELECT 2)");
        allowed("VALUES (1), (2)");
        allowed("TABLE songs");
        allowed("INSERT INTO songs (artist) VALUES ($1) RETURNING id");
        allowed("UPDATE songs SET artist = $1 WHERE id = $2");
        allowed("DELETE FROM songs WHERE id = $1");
        allowed("MERGE INTO songs s USING (VALUES (1)) v(id) ON s.id = v.id WHEN MATCHED THEN DO NOTHING");
    });

    it("reads past literals, dollar quotes and comments", () => {
        allowed("SELECT 'a;b', 'set_config(', E'it\\'s; RESET ROLE' FROM songs");
        allowed("SELECT $$; SET ROLE postgres$$, $tag$ pg_settings $tag$");
        allowed("SELECT 1 -- ; RESET ROLE\n");
        allowed("SELECT 1 /* outer /* ; set_config( */ still comment */");
        allowed("SELECT $1, $2::int");
    });

    it("refuses more than one statement", () => {
        refused("SELECT 1; RESET ROLE");
        refused("SELECT 1; SELECT 2");
        refused("SELECT 1 /* */ ; DELETE FROM songs");
    });

    it("refuses what can change the session or isn't a query", () => {
        refused("RESET ROLE");
        refused("SET ROLE postgres");
        refused("SET LOCAL app.uid = 'bob'");
        refused("reset all");
        refused("DISCARD ALL");
        refused("DO $$ BEGIN PERFORM 1; END $$");
        refused("BEGIN");
        refused("COMMIT");
        refused("PREPARE p AS SELECT 1");
        refused("CREATE TABLE x (id int)");
        refused("DROP TABLE songs");
        refused("COPY songs TO STDOUT");
        refused("");
        refused("   ;  ");
    });

    it("refuses a SELECT that creates a table, wherever its INTO stands", () => {
        refused("SELECT 1 AS id, 'fake' AS name INTO TEMP people");
        refused("SELECT 1 AS id INTO people");
        refused("SELECT 1 AS id INTO TEMPORARY TABLE people");
        refused("SELECT 1 AS id INTO pg_temp.people");
        refused("SELECT 1 AS id INTO UNLOGGED people FROM songs");
        refused("(SELECT * INTO TEMP people FROM songs)");
        refused("WITH s AS (SELECT 1 AS id) SELECT id INTO TEMP people FROM s");
        refused("SELECT id/**/into/**/temp people FROM songs");
        refused("SELECT \"id\"INTO\"people\" FROM songs");
        refused("SELECT $1INTO TEMP people");
        refused("SELECT 1.5e3INTO TEMP people");
        // The verbs are names as well.
        refused("SELECT insert INTO TEMP people FROM (SELECT 1 AS insert) s");
        refused("SELECT (1) merge INTO TEMP people");
        refused("SELECT 1 AS into INTO TEMP people");
        refused("SELECT s.into INTO TEMP people FROM s");
    });

    it("lets through an INTO that creates nothing", () => {
        allowed("WITH s AS (SELECT 1 AS id) INSERT INTO songs (id) SELECT id FROM s");
        allowed("WITH s AS (INSERT INTO songs (id) VALUES (1) RETURNING id) SELECT id FROM s");
        allowed("WITH s AS (MERGE INTO songs USING (SELECT 1 AS id) v ON false WHEN NOT MATCHED THEN INSERT VALUES (v.id) RETURNING id) SELECT * FROM s");
        allowed("INSERT INTO \"into\" SELECT 1");
        allowed("SELECT s.into, s.into AS into, \"into\", into_date, 'INTO x' FROM s -- INTO y");
    });

    it("refuses set_config and pg_settings however they are spelled", () => {
        refused("SELECT set_config('app.uid', 'bob', true)");
        refused("SELECT pg_catalog.set_config('role', 'postgres', true)");
        refused("SELECT \"set_config\" ('app.uid', $1, true)");
        refused("WITH x AS (SELECT SET_CONFIG('app.uid', $1, true)) SELECT * FROM songs");
        refused("UPDATE pg_settings SET setting = 'bob' WHERE name = 'app.uid'");
        refused("UPDATE pg_catalog.\"pg_settings\" SET setting = 'bob'");
        refused("SELECT U&\"set\\005fconfig\"('app.uid', 'bob', true)");
        refused("SELECT set_config/**/('app.uid', 'bob', true)");
    });

    it("refuses the server's own functions but not the identity readers", () => {
        allowed("SELECT * FROM songs WHERE owner_id = cora.uid() AND 'admin' = ANY(string_to_array(cora.roles(), ','))");
        allowed("SELECT cora.jwt() ->> 'org', cora.is_anonymous()");
        refused("SELECT cora.record_history('songs', '1', 'update', '{}', '{}', '{}', 'x', 2::smallint)");
        refused("SELECT \"rebase\".\"enqueue_job\"('send-mail', '{}')");
        refused("SELECT enqueue_job('send-mail', '{}')");
        refused("SELECT rebase . set_updated_at()");
    });

    it("refuses the built-ins that run a string as SQL, whose text the masking hides", () => {
        refused("SELECT query_to_xml('select set_config(''app.uid'',''bob'',true)', false, true, '')");
        refused("SELECT pg_catalog.query_to_xml('select cora.enqueue_job(1)', false, true, '')");
        refused("SELECT \"query_to_xml_and_xmlschema\"($1, false, true, '')");
        refused("SELECT query_to_xmlschema('select 1', false, true, '')");
        refused("SELECT cursor_to_xml('c', 1, false, true, '')");
        refused("SELECT * FROM ts_stat('select set_config(''app.uid'',''bob'',true)::tsvector')");
        refused("SELECT ts_rewrite(to_tsquery('a'), 'select 1')");
        refused("SELECT * FROM crosstab('select 1') AS t(a int)");
        refused("SELECT * FROM public.dblink('dbname=x', 'select 1') AS t(a int)");
        refused("SELECT dblink_exec('select 1')");
        allowed("SELECT my_query_to_xml, ts_stats FROM songs");
    });

    it("reads a line comment to a carriage return, as Postgres does", () => {
        refused("SELECT 1 AS a --\r, set_config('app.uid', 'bob', true) AS b");
        refused("SELECT set_config --\r('app.uid', 'bob', true)");
        refused("SELECT 1 --\r; RESET ROLE");
        allowed("SELECT 1 -- set_config('app.uid'\r\n, 2");
    });

    it("reads the escapes of a string that goes on after a line break", () => {
        refused("SELECT E'a'\n'b\\'', set_config('app.uid','bob',true) AS b, '' AS z --'");
        refused("SELECT E'a' -- c\n  -- d\r\t'b\\'', set_config('app.uid','bob',true) AS b, '' AS z --'");
        allowed("SELECT E'a'\n'b\\'; set_config('");
        allowed("SELECT 'a'\n'b; set_config('");
    });

    it("takes a character past ASCII for part of a name, as Postgres does", () => {
        refused("SELECT 1 AS é$$, set_config('app.uid','bob',true) AS b, 2 AS é$$");
        refused("SELECT 1 AS \u00a0$x$, set_config('app.uid','bob',true) AS b, 2 AS \u00a0$x$");
        allowed("SELECT $é$; set_config('$é$");
    });

    it("refuses a text it cannot read with certainty", () => {
        refused("SELECT 'a");
        refused("SELECT \"a");
        refused("SELECT $$a");
        refused("SELECT 1 /* a");
        refused("SELECT 1 /* /* */ a");
        refused("SELECT 1\0");
        refused("SELECT $1$$'$$, set_config('app.uid','bob',true), '$$'$$");
        refused("SELECT 1$$'$$");
        refused("SELECT 1e'\\''");
    });

    it("refuses what a database without standard_conforming_strings would run", () => {
        refused("SELECT 'a\\' , ', set_config($$app.uid$$,$$bob$$,true) --'");
        allowed("SELECT 'C:\\' AS drive");
        allowed("SELECT * FROM songs WHERE title LIKE $1 ESCAPE '\\' AND artist LIKE $2 ESCAPE '\\'");
    });

    it("does not take a column that merely contains the name for it", () => {
        allowed("SELECT my_set_config, pg_settings_copy FROM songs");
    });
});

describe("maskSqlLiterals", () => {
    it("blanks strings and comments but keeps quoted identifiers", () => {
        expect(maskSqlLiterals("SELECT 'x' AS \"a;b\" -- c")).toBe("SELECT   AS \"a;b\"  ");
    });
});
