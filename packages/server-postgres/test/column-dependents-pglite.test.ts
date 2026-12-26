/**
 * The blocks that let a plan drop or retype a column a policy or a view reads
 * (`schema/column-dependents-sql.ts`), run on a real database.
 *
 * Before them, a column a rule read could never be dropped or renamed: Postgres
 * refused the statement in a push, and in a migration, where the file that
 * could not apply then stopped every later `cora db generate`.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { detectDestructiveStatements } from "../src/schema/destructive-sql";
import { dependentsQuery, finishDependentsSql, releaseDependentsSql, restoreDependentsSql } from "../src/schema/column-dependents-sql";
import { COMPAT_SCHEMA_COMMENT } from "../src/schema/legacy-schema";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE ROLE app_user NOLOGIN;
        CREATE TABLE public.notes (id int PRIMARY KEY, owner varchar(40), team text, body text);
        CREATE TABLE public.tags (id int PRIMARY KEY, note_id int);
        INSERT INTO public.notes VALUES (1, 'ana', 'red', 'x'), (2, 'bo', 'blue', 'y');
        ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.notes, public.tags TO app_user;
    `);
});
afterEach(async () => { await db.close(); });

const DECLARED = [{ schema: "public", table: "notes", name: "notes_open" }, { schema: "public", table: "tags", name: "tags_rule" }];
const STAMP = `rebase:${"a".repeat(64)}`;

const policies = async () => (await db.query<{ p: string }>(
    `SELECT policyname || ' ' || permissive || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '-') || ' ' || coalesce(with_check, '-') AS p FROM pg_policies ORDER BY policyname`
)).rows.map(row => row.p);
const visible = async () => {
    await db.exec("SET ROLE app_user");
    try {
        return (await db.query<{ id: number }>("SELECT id FROM public.notes ORDER BY id")).rows.map(row => row.id);
    } finally {
        await db.exec("RESET ROLE");
    }
};

/** What push and a migration do up to the declared policies. */
async function change(sql: string): Promise<void> {
    const release = releaseDependentsSql(sql, DECLARED);
    await db.exec(["BEGIN;", release, sql, release && restoreDependentsSql(), "COMMIT;"].join("\n")).catch(async (error: unknown) => {
        await db.exec("ROLLBACK");
        throw error;
    });
}

describe("dropping a column a policy reads", () => {
    it("closes the table where the policy narrowed it, until the declared rule is written", async () => {
        await db.exec(`
            CREATE POLICY notes_open ON public.notes FOR SELECT USING (true);
            CREATE POLICY notes_select_0123abc ON public.notes AS RESTRICTIVE FOR SELECT USING (owner = 'ana');
        `);
        expect(await visible()).toEqual([1]);
        await change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`);
        // Not [1, 2], which is what dropping the restrictive policy would serve.
        expect(await visible()).toEqual([]);
        await db.exec(finishDependentsSql());
        expect(await policies()).toEqual(["notes_open PERMISSIVE SELECT {public} true -"]);
        expect((await db.query("SELECT to_regclass('pg_temp.cora_dependents') AS t")).rows).toEqual([{ t: null }]);
    });

    it("keeps a declared rule that refuses everybody, written over the closed one", async () => {
        await db.exec(`
            CREATE POLICY notes_open ON public.notes FOR SELECT USING (true);
            CREATE POLICY notes_select_0123abc ON public.notes AS RESTRICTIVE FOR SELECT USING (owner = 'ana');
        `);
        await change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`);
        // As a migration writes the declared policies.
        await db.exec(`
            DROP POLICY IF EXISTS notes_select_0123abc ON public.notes;
            CREATE POLICY notes_select_0123abc ON public.notes AS RESTRICTIVE FOR SELECT USING (false);
        `);
        await db.exec(finishDependentsSql());
        expect(await visible()).toEqual([]);
    });

    it("keeps the closed policy's stamp, so a boot sees it is not the declared one and cleans it up", async () => {
        await db.exec(`
            CREATE POLICY mine ON public.notes AS RESTRICTIVE FOR ALL USING (owner = 'ana');
            COMMENT ON POLICY mine ON public.notes IS '${STAMP}';
        `);
        await change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`);
        expect(await policies()).toEqual(["mine RESTRICTIVE ALL {public} false false"]);
        expect((await db.query("SELECT obj_description(oid, 'pg_policy') AS c FROM pg_policy")).rows).toEqual([{ c: STAMP }]);
    });

    it("leaves a rule the finished migration wrote again alone", async () => {
        await db.exec(`CREATE POLICY notes_open ON public.notes AS RESTRICTIVE FOR INSERT WITH CHECK (owner = 'ana');`);
        await change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`);
        await db.exec(`DROP POLICY notes_open ON public.notes; CREATE POLICY notes_open ON public.notes AS RESTRICTIVE FOR INSERT WITH CHECK (team = 'red');`);
        await db.exec(finishDependentsSql());
        expect(await policies()).toEqual(["notes_open RESTRICTIVE INSERT {public} - (team = 'red'::text)"]);
    });

    it("handles the rule of another table that reads the column, and a dropped table", async () => {
        await db.exec(`CREATE POLICY tags_rule ON public.tags USING (EXISTS (SELECT 1 FROM public.notes n WHERE n.id = note_id AND n.owner = 'ana'));`);
        await change(`DROP TABLE "public"."notes";`);
        expect(await policies()).toEqual([]);
    });

    it("refuses, naming it, a policy Corabase did not write", async () => {
        await db.exec(`CREATE POLICY "by hand" ON public.notes USING (owner = 'ana');`);
        await expect(change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`)).rejects.toThrow(/policy "by hand" on public\.notes reads a column this change drops/);
        expect(await policies()).toHaveLength(1);
    });
});

describe("retyping a column a policy reads", () => {
    it("puts every policy back as it was, one written by hand included", async () => {
        await db.exec(`
            CREATE POLICY "by hand" ON public.notes AS RESTRICTIVE FOR UPDATE TO app_user USING (owner = 'ana') WITH CHECK (owner <> 'x');
            COMMENT ON POLICY "by hand" ON public.notes IS 'it''s mine';
            CREATE POLICY notes_open ON public.notes USING (owner = 'ana');
        `);
        const before = await policies();
        await change(`ALTER TABLE "public"."notes" ALTER COLUMN "owner" TYPE varchar(80);`);
        expect(await policies()).toEqual(before);
        expect((await db.query("SELECT obj_description(oid, 'pg_policy') AS c FROM pg_policy WHERE polname = 'by hand'")).rows).toEqual([{ c: "it's mine" }]);
    });

    it("leaves a declared rule the new type does not fit closed, and refuses one written by hand", async () => {
        await db.exec("DELETE FROM public.notes; CREATE POLICY notes_open ON public.notes AS RESTRICTIVE USING (team = 'red');");
        const retype = `ALTER TABLE "public"."notes" ALTER COLUMN "team" TYPE integer USING 0;`;
        await change(retype);
        expect(await policies()).toEqual(["notes_open RESTRICTIVE ALL {public} false false"]);
        await db.exec(`ALTER TABLE public.notes ALTER COLUMN team TYPE text; CREATE POLICY "by hand" ON public.notes USING (team = 'red');`);
        await expect(change(retype)).rejects.toThrow(/"by hand" on public\.notes cannot be put back/);
    });
});

describe("a view that reads the column", () => {
    const view = (name: string, query: string, comment: string) => `CREATE VIEW public.${name} AS ${query}; COMMENT ON VIEW public.${name} IS '${comment}';`;

    it("goes with the views and the rules that read it, for views.sql to create again", async () => {
        await db.exec(`
            CREATE MATERIALIZED VIEW public.stats_rebase_rows AS SELECT owner, count(*) AS n FROM public.notes GROUP BY owner;
            COMMENT ON MATERIALIZED VIEW public.stats_rebase_rows IS 'rebase:view-rows:1';
            ${view("stats", "SELECT * FROM public.stats_rebase_rows", "rebase:view:1")}
            CREATE POLICY tags_rule ON public.tags AS RESTRICTIVE USING (note_id IN (SELECT n FROM public.stats));
        `);
        await change(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`);
        expect((await db.query("SELECT relname FROM pg_class WHERE relkind IN ('v', 'm') AND relnamespace = 'public'::regnamespace")).rows).toEqual([]);
        expect(await policies()).toEqual(["tags_rule RESTRICTIVE ALL {public} false false"]);
    });

    it("is refused, by name, when Corabase did not create it", async () => {
        await db.exec(view("by_hand", "SELECT owner FROM public.notes", "a report"));
        await expect(change(`ALTER TABLE "public"."notes" ALTER COLUMN "owner" TYPE text;`)).rejects.toThrow(/view public\.by_hand reads a column/);
    });
});

it("writes nothing for a plan that drops and retypes nothing", () => {
    expect(releaseDependentsSql(`ALTER TABLE "public"."notes" ADD COLUMN "c" text NULL;`, DECLARED)).toBe("");
});

it("is not a destructive change by itself: `--refuse-destructive` lets a widening through", () => {
    const widen = `ALTER TABLE "public"."notes" ALTER COLUMN "owner" TYPE text;`;
    const migration = [releaseDependentsSql(widen, DECLARED), widen, restoreDependentsSql(), finishDependentsSql()].join("\n");
    const types = [{ schema: "public", table: "notes", column: "owner", type: "character varying(40)" }];
    expect(detectDestructiveStatements(migration, types)).toEqual([]);
    expect(detectDestructiveStatements(migration.replace(widen, `ALTER TABLE "public"."notes" DROP COLUMN "owner";`), types)).toHaveLength(1);
});

it("leaves the compatibility views to what lifts them", async () => {
    await db.exec(`CREATE SCHEMA rebase; COMMENT ON SCHEMA rebase IS '${COMPAT_SCHEMA_COMMENT.replace(/'/g, "''")}'; CREATE VIEW rebase.notes AS SELECT * FROM public.notes;`);
    const query = dependentsQuery(`ALTER TABLE "public"."notes" DROP COLUMN "owner";`, DECLARED);
    expect((await db.query(query ?? "")).rows).toEqual([]);
});
