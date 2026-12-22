/**
 * The request role is granted a table once its row-level security is in
 * force, never before.
 *
 * A boot granted the role at connect and secured the tables after. In between,
 * a table an earlier boot had taken out of the role's reach was in it again,
 * for every server on the database, those already serving included.
 *
 * Watched from inside the database: after each DDL statement of a boot, an
 * event trigger notes what the role reaches and whether RLS is on. What a
 * transaction leaves when it commits is what another session can see.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";

import { liveApplyProject, type StandOptions } from "./helpers/live-apply-stand";

const TIMEOUT = 120_000;

const table = (name: string, rls: string): string => [
    "import { defineTable, col } from \"@corabase/types\";",
    `export const ${name} = defineTable("${name}", {`,
    "    columns: { id: col.serial().primaryKey(), title: col.text(), org_id: col.text() },",
    `    rls: ${rls}`,
    "});",
    ""
].join("\n");
const OWN_ORG = "[{ operation: \"select\", using: \"{org_id} = 'org-a'\" }]";
const EVERYONE = "[{ operation: \"select\", access: \"authenticated\" }]";
const files = (rls: string) => ({
    "index.ts": "export { posts } from \"./posts\";\nexport { ledger } from \"./ledger\";\n",
    "posts.ts": table("posts", EVERYONE),
    "ledger.ts": table("ledger", rls)
});

const LEDGER = `
    CREATE TABLE ledger (id serial PRIMARY KEY, title text, org_id text);
    INSERT INTO ledger (title, org_id) VALUES ('secret', 'org-b');`;

/** Postgres refuses `tag` on `ledger`. */
const refuse = (tag: "ALTER TABLE" | "DROP POLICY"): string => `
    CREATE FUNCTION refuse_ledger() RETURNS event_trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF ${tag === "ALTER TABLE"
        ? "EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands() WHERE object_identity = 'public.ledger')"
        : "EXISTS (SELECT 1 FROM pg_event_trigger_dropped_objects() WHERE object_type = 'policy' AND 'ledger' = ANY(address_names))"} THEN
            RAISE EXCEPTION 'must be owner of table ledger';
        END IF;
    END $$;
    CREATE EVENT TRIGGER refuse_ledger ON ${tag === "ALTER TABLE" ? "ddl_command_end" : "sql_drop"} WHEN TAG IN ('${tag}') EXECUTE FUNCTION refuse_ledger();`;

const WATCH = `
    CREATE SCHEMA watch;
    CREATE TABLE watch.seen (at bigserial, tx bigint, tag text, relname text, rls boolean, reads boolean);
    CREATE FUNCTION watch.note() RETURNS event_trigger LANGUAGE plpgsql AS $$
    BEGIN
        INSERT INTO watch.seen (tx, tag, relname, rls, reads)
        SELECT txid_current(), tg_tag, c.relname, c.relrowsecurity, has_table_privilege('cora_user', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
          FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('ledger', 'posts');
    END $$;
    CREATE EVENT TRIGGER watch_ddl ON ddl_command_end EXECUTE FUNCTION watch.note();`;

interface Seen { tag: string; rls: boolean; reads: boolean }

/** What other sessions could see of `ledger` while `work` ran, one entry for each commit. */
async function watching(db: PGlite, work: () => Promise<unknown>): Promise<Seen[]> {
    await db.exec(WATCH);
    await work();
    const { rows } = await db.query<Seen>(
        "SELECT DISTINCT ON (tx) tag, rls, reads FROM watch.seen WHERE relname = 'ledger' ORDER BY tx, at DESC");
    await db.exec("DROP EVENT TRIGGER watch_ddl; DROP SCHEMA watch CASCADE");
    return rows;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
});
const project = (rls: string, options: StandOptions) => liveApplyProject(files(rls), cleanups, options);
const reach = async (p: Awaited<ReturnType<typeof project>>) => (await p.grants()).find(row => row.relname === "ledger");
const CLOSED = { relname: "ledger", reads: false, writes: false };
const NOTE = { op: "createTable", table: { name: "notes", columns: { id: { type: { kind: "integer" }, primaryKey: true } }, rls: "admin-only" } } as const;

describe.each(["managed", "schema"] as const)("a boot on a table out of the request role's reach (grants: %s)", (grants) => {
    it("never opens it while row-level security cannot be enabled", async () => {
        const p = await project(OWN_ORG, { grants, prepare: async db => { await db.exec(LEDGER + refuse("ALTER TABLE")); } });
        expect(await reach(p)).toEqual(CLOSED);
        const seen = await watching(p.db, p.restart);
        expect(seen.filter(step => step.reads)).toEqual([]);
        expect(await reach(p)).toEqual(CLOSED);
    }, TIMEOUT);

    it("opens it after row-level security is on, once it can be", async () => {
        const p = await project(OWN_ORG, { grants, prepare: async db => { await db.exec(LEDGER + refuse("ALTER TABLE")); } });
        await p.db.exec("DROP EVENT TRIGGER refuse_ledger");
        const seen = await watching(p.db, p.restart);
        expect(seen.some(step => step.reads && step.rls)).toBe(true);
        expect(seen.filter(step => step.reads && !step.rls)).toEqual([]);
        expect(await reach(p)).toEqual({ relname: "ledger", reads: true, writes: true });
        expect((await p.get("orgA", "/api/data/ledger")).titles).toEqual([]);
    }, TIMEOUT);

    it("never opens it while it keeps a policy that grants what is no longer declared", async () => {
        const p = await project(EVERYONE, { grants, prepare: async db => { await db.exec(LEDGER); } });
        expect((await p.get("orgA", "/api/data/ledger")).titles).toHaveLength(1);
        await p.db.exec(refuse("DROP POLICY"));
        p.editByHand(files(OWN_ORG));
        await p.restart();
        expect(await reach(p)).toEqual(CLOSED);

        const seen = await watching(p.db, p.restart);
        expect(seen.filter(step => step.reads)).toEqual([]);
        await p.apply(NOTE);
        expect(await reach(p)).toEqual(CLOSED);

        await p.db.exec("DROP EVENT TRIGGER refuse_ledger");
        await p.restart();
        expect(await reach(p)).toEqual({ relname: "ledger", reads: true, writes: true });
        expect((await p.get("orgA", "/api/data/ledger")).titles).toEqual([]);
    }, TIMEOUT);
});
