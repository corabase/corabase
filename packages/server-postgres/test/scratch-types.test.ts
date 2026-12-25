import { PGlite } from "@electric-sql/pglite";
import { SCRATCH_TYPES_SQL, excludesBesideScratchTypes, neededScratchTypes, scratchTypesSetupSql, withoutScratchEnums, type ScratchType } from "../src/schema/scratch-types";

const type = (kind: ScratchType["kind"], name: string, more: Partial<ScratchType> = {}): ScratchType => ({
    kind, name, schema: "public", names: [name], usedBy: [], present: "false", create: `CREATE DOMAIN public.${name} AS text`, onPath: true, ...more
});
const DECLARED = `CREATE TABLE "public"."items" ("mail" email, "id" uuid DEFAULT uuid_generate_v4());`;

describe("the types Atlas's scratch database is given", () => {
    it("are those the tables name, and what those are made of", () => {
        const citext = type("extension", "citext", { names: ["citext", "citext_eq"] });
        const email = type("domain", "email", { create: "CREATE DOMAIN public.email AS public.citext" });
        const uuid = type("extension", "uuid-ossp", { names: ["uuid_generate_v4"] });
        const needed = neededScratchTypes([citext, uuid, email, type("domain", "phone")], DECLARED, []);
        expect(needed.map(each => each.name)).toEqual(["citext", "uuid-ossp", "email"]);
        // The statement says only `email`, and citext has to be there before it.
        expect(needed[0].names).toContain("email");
    });

    it("are also those a live copy of a declared table has, and no other table's", () => {
        const used = type("domain", "phone", { usedBy: [`"public"."items"`] });
        const theirs = type("domain", "zip", { usedBy: [`"other"."theirs"`] });
        const slug = type("extension", "slugs", { names: ["make_slug"] });
        expect(neededScratchTypes([used, theirs, slug], DECLARED, [{ table: `"public"."items"`, sql: "make_slug()" }]).map(each => each.name))
            .toEqual(["phone", "slugs"]);
    });

    it("are none without a table, and no enum of a schema the project declares", () => {
        expect(neededScratchTypes([type("domain", "email")], "CREATE SCHEMA x;", [])).toEqual([]);
        expect(neededScratchTypes([type("enum", "email")], `CREATE TYPE "public"."email" AS ENUM ('a');\n${DECLARED}`, [])).toEqual([]);
    });

    it("are an enum of the project's schema that a column names and nothing declares", () => {
        const mood = type("enum", "mood");
        expect(neededScratchTypes([mood], 'CREATE TABLE "public"."t" ("e" mood);', [])).toMatchObject([{ name: "mood" }]);
        expect(neededScratchTypes([mood], 'CREATE TYPE "public"."mood" AS ENUM (\'a\');\nCREATE TABLE "public"."t" ("e" "public"."mood");', [])).toEqual([]);
    });

    it("are no enum that only shares its name with a column", () => {
        const status = type("enum", "status", { schema: "shop", onPath: false });
        const column = `CREATE TABLE "public"."items" ("status" text);`;
        expect(neededScratchTypes([status, { ...status, usedBy: [`"shop"."sales"`] }, { ...status, onPath: true }], column, [])).toEqual([]);
        expect(neededScratchTypes([status], `CREATE TABLE "public"."items" ("status" "shop"."status");`, [])).toHaveLength(1);
        expect(neededScratchTypes([{ ...status, onPath: true }], `CREATE TABLE "public"."items" ("now" status);`, [])).toHaveLength(1);
        expect(neededScratchTypes([{ ...status, usedBy: [`"public"."items"`] }], column, [])).toHaveLength(1);
    });

    it("are a function that is called, and no column that shares its name", () => {
        const low = type("function", "low", { create: "CREATE FUNCTION public.low(text) RETURNS text" });
        expect(neededScratchTypes([low], `CREATE TABLE "public"."items" ("low" text);`, [])).toEqual([]);
        expect(neededScratchTypes([low], `CREATE TABLE "public"."items" ("mail" text GENERATED ALWAYS AS (low(mail)) STORED);`, [])).toHaveLength(1);
        expect(neededScratchTypes([{ ...low, usedBy: [`"public"."items"`] }], `CREATE TABLE "public"."items" ("low" text);`, [])).toHaveLength(1);
    });

    it("are read from the database: the functions and sequences its tables call, made without what they do", async () => {
        const db = new PGlite();
        await db.exec(`
            CREATE SCHEMA auth;
            CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT gen_random_uuid() $$;
            CREATE TABLE secrets (id serial PRIMARY KEY, word text);
            CREATE FUNCTION low(value text, fallback text DEFAULT 'x') RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(value) $$;
            CREATE FUNCTION word_of(secrets) RETURNS text LANGUAGE sql AS $$ SELECT $1.word $$;
            CREATE SEQUENCE ticket_no;
            CREATE TABLE items (id serial PRIMARY KEY, owner uuid DEFAULT auth.uid(), number bigint DEFAULT nextval('ticket_no'), mail text,
                mail_low text GENERATED ALWAYS AS (low(mail)) STORED);
            CREATE INDEX ON items (low(mail));
            CREATE TABLE renamed_from (id serial PRIMARY KEY); ALTER TABLE renamed_from RENAME TO renamed_to;
            CREATE DOMAIN short AS varchar(20) COLLATE "C";`);
        const { rows } = await db.query<ScratchType>(SCRATCH_TYPES_SQL, [["public"]]);
        expect(rows.map(row => [row.kind, `${row.schema}.${row.name}`, row.usedBy])).toEqual([
            ["function", "auth.uid", [`"public"."items"`]],
            ["function", "public.low", [`"public"."items"`]],
            ["sequence", "public.ticket_no", [`"public"."items"`]],
            // Not named after its column, so not one a serial makes.
            ["sequence", "public.renamed_from_id_seq", [`"public"."renamed_to"`]],
            ["domain", "public.short", null]
        ]);
        expect(rows.at(-1)?.create).toContain(`COLLATE pg_catalog."C"`);
        const scratch = new PGlite();
        await scratch.exec("CREATE SCHEMA auth");
        for (const row of rows) {
            expect((await scratch.query<{ there: boolean }>(`SELECT ${row.present} AS there`)).rows).toEqual([{ there: false }]);
            await scratch.exec(row.create);
            expect((await scratch.query<{ there: boolean }>(`SELECT ${row.present} AS there`)).rows).toEqual([{ there: true }]);
        }
        await scratch.exec("CREATE TABLE items (mail text, mail_low text GENERATED ALWAYS AS (low(mail)) STORED); CREATE INDEX ON items (low(mail));");
        await Promise.all([db.close(), scratch.close()]);
    });

    // `db generate` replays the migrations, and the first one of a project has its policies.
    it("are a function only a policy or a view calls, made before the statement that calls it", async () => {
        const db = new PGlite();
        await db.exec("CREATE FUNCTION owns(id text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;");
        const { rows } = await db.query<ScratchType>(SCRATCH_TYPES_SQL, [["public"]]);
        const migration = [
            `CREATE TABLE "public"."items" ("id" int);`,
            `CREATE POLICY "mine" ON "public"."items" FOR DELETE USING (owns("id"::text));`,
            `CREATE VIEW "public"."my_items" AS SELECT "id" FROM "public"."items" WHERE owns("id"::text);`
        ];
        const scratch = new PGlite();
        await scratch.exec(scratchTypesSetupSql(neededScratchTypes(rows.map(row => ({ ...row, usedBy: row.usedBy ?? [] })), migration.join("\n"), []), false));
        for (const statement of migration) {
            await scratch.exec("DROP FUNCTION IF EXISTS owns(text) CASCADE");
            await scratch.exec(statement);
        }
        await Promise.all([db.close(), scratch.close()]);
    });

    it("stay quoted, whatever they are called", () => {
        const sql = scratchTypesSetupSql([type("domain", "it's", { schema: "a\"b" })], false);
        expect(sql).toContain(`'CREATE SCHEMA IF NOT EXISTS "a""b"'`);
        expect(sql).toContain(String.raw`'\y(it\''s)\y'`);
    });

    it("show their schema to Atlas, and nothing else in it", async () => {
        const objectsIn = async () => ["level", "theirs"];
        const excludes = ["ext", "ext.*", "other", "other.*", "legacy", "legacy.*"];
        const types = [type("extension", "hstore", { schema: "ext" }), type("enum", "level", { schema: "other" })];
        expect(await excludesBesideScratchTypes(excludes, types, objectsIn)).toEqual(["ext.*", "other.theirs", "legacy", "legacy.*"]);
    });

    it("leave no enum in a migration", () => {
        const migration = [
            "-- Create enum type \"level\"", `CREATE TYPE "other"."level" AS ENUM ('lo', 'it''s; hi');`,
            `CREATE TYPE "public"."mood" AS ENUM ('a');`, `CREATE TABLE "public"."items" ("l" "other"."level");`, `DROP TYPE "other"."level";`
        ].join("\n");
        expect(withoutScratchEnums(migration, [type("enum", "level", { schema: "other" })]))
            .toBe(`CREATE TYPE "public"."mood" AS ENUM ('a');\nCREATE TABLE "public"."items" ("l" "other"."level");\n`);
    });
});
