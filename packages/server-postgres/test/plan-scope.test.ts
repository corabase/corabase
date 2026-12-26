/**
 * A push stops over a statement that drops or changes something the project
 * does not declare, whatever flag it was given: the exclude list keeps Atlas
 * off those, and this is what stands when one was missed.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { extractPlanStatements } from "../src/schema/destructive-sql";
import { CATALOGUE_OBJECTS_SQL, outOfScopeStatements, takenNames, unknownStatements, unusedTypeExcludes, type CatalogueObject } from "../src/schema/plan-scope";

let pg: PGlite;
let objects: CatalogueObject[];
const DESIRED = `CREATE TYPE "public"."notes_kind" AS ENUM ('a');\nCREATE TABLE "public"."notes" ();\nCREATE INDEX "notes_named" ON "public"."notes" ("id");\nCREATE TYPE "public"."declared_only" AS ENUM ('a');`;
const outside = (...statements: string[]) => outOfScopeStatements(statements, objects, ["public.notes", "blog.posts"], DESIRED);

beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
        CREATE ROLE crm; CREATE ROLE app; CREATE SCHEMA blog;
        GRANT CREATE ON SCHEMA public TO crm;
        CREATE TYPE notes_kind AS ENUM ('a'); CREATE TYPE notes_old AS ENUM ('a'); CREATE TYPE declared_only AS ENUM ('a');
        CREATE TABLE notes (id serial PRIMARY KEY, kind notes_kind, old notes_old[]);
        CREATE INDEX notes_kind_ix_0a1b2c3 ON notes (kind); CREATE INDEX notes_named ON notes (kind); CREATE INDEX "by kind, newest" ON notes (kind);
        CREATE TABLE blog.posts (id int PRIMARY KEY);
        SET ROLE crm;
        CREATE TYPE crm_status AS ENUM ('open'); CREATE TYPE crm_unused AS ENUM ('a');
        CREATE TABLE crm_customers (id serial PRIMARY KEY, status crm_status);
        CREATE SEQUENCE crm_numbers;
        RESET ROLE;
        SET ROLE app;
    `);
    objects = (await pg.query<CatalogueObject>(CATALOGUE_OBJECTS_SQL)).rows;
});
afterAll(async () => pg.close());

describe("the statements a push does not run", () => {
    it.each([
        `DROP TABLE "public"."crm_customers"`,
        `DROP TABLE "public"."notes", "public"."crm_customers"`,
        `ALTER TABLE "public"."crm_customers" DROP COLUMN "status"`,
        `DROP INDEX "public"."crm_customers_pkey"`,
        `CREATE INDEX CONCURRENTLY "x" ON "public"."crm_customers" ("status")`,
        // Made by hand, on a table of the project's.
        `DROP INDEX "public"."by kind, newest"`,
        `DROP TYPE "public"."crm_status"`,
        `ALTER TYPE "public"."crm_status" ADD VALUE 'won'`,
        `DROP TYPE "public"."crm_unused"`,
        `DROP SEQUENCE IF EXISTS "public"."crm_numbers"`,
        `DROP SEQUENCE "public"."crm_customers_id_seq"`,
        `DROP VIEW "public"."crm_names"`,
        `DROP SCHEMA "other" CASCADE`,
        // Behind a comment, and behind another statement.
        `/* x */ DROP TABLE "public"."crm_customers"`,
        `-- x\nDROP TABLE "public"."crm_customers"`,
        `ALTER TABLE "public"."notes" ADD COLUMN a int; DROP TABLE "public"."crm_customers"`,
        `COMMENT ON TABLE "public"."crm_customers" IS 'x'`,
        `COMMENT ON COLUMN "public"."crm_customers"."id" IS NULL`,
        `COMMENT ON CONSTRAINT "crm_customers_pkey" ON "public"."crm_customers" IS 'x'`,
        `ALTER SEQUENCE "public"."crm_numbers" OWNED BY "public"."notes"."id"`,
        // Not in the catalogue when it was read: it appeared since.
        `DROP TABLE "public"."made_meanwhile"`,
        `DROP INDEX CONCURRENTLY public.made_meanwhile`
    ])("%s", statement => {
        expect(outside(statement)).toEqual([statement]);
    });

    it.each([
        `CREATE TABLE "public"."crm_new" ("id" integer NOT NULL)`,
        `ALTER TABLE "public"."notes" DROP COLUMN "kind", ADD COLUMN "x" text`,
        `CREATE UNIQUE INDEX "notes_x" ON "public"."notes" ("x")`,
        `DROP INDEX "public"."notes_kind_ix_0a1b2c3"`,
        `DROP INDEX "public"."notes_named"`,
        `DROP TYPE "public"."notes_kind"`,
        `DROP TYPE "public"."notes_old"`,
        `ALTER TYPE "public"."declared_only" ADD VALUE 'b'`,
        `DROP SEQUENCE "public"."notes_id_seq"`,
        `CREATE SCHEMA "blog"`,
        `CREATE TYPE "public"."k" AS ENUM ('DROP TABLE crm; x')`,
        `CREATE SEQUENCE IF NOT EXISTS "public"."notes_n_seq"`,
        `ALTER SEQUENCE "public"."notes_n_seq" OWNED BY "public"."notes"."n"`,
        `CREATE INDEX CONCURRENTLY "by a ON b" ON "public"."notes" ("id") WHERE (body = ' ON crm ')`,
        `COMMENT ON COLUMN "public"."notes"."kind" IS 'a; b'`,
        `COMMENT ON TYPE "public"."notes_kind" IS NULL`,
        // A UNIQUE column's, which schema.sql names nowhere.
        `COMMENT ON INDEX "public"."notes_pkey" IS NULL`,
        `ALTER TABLE "blog"."posts" ADD COLUMN "note" text DEFAULT 'DROP TABLE "public"."crm_customers"'`
    ])("but does run %s", statement => {
        expect(outside(statement)).toEqual([]);
    });
});

it.each([
    `TRUNCATE "public"."crm_customers"`,
    `REVOKE ALL ON "public"."crm_customers" FROM PUBLIC`,
    `DROP FUNCTION "public"."crm_f"()`,
    `DROP TRIGGER "t" ON "public"."crm_customers"`,
    `DROP POLICY "p" ON "public"."crm_customers"`,
    `ALTER POLICY "p" ON "public"."crm_customers" USING (true)`,
    `CREATE TRIGGER t BEFORE INSERT ON "public"."crm_customers" EXECUTE FUNCTION f()`,
    `DROP EXTENSION "citext"`,
    `DO $$ BEGIN DROP TABLE crm_customers; END $$`,
    // Atlas plans none of these for a declared table either.
    `TRUNCATE "public"."notes"`,
    `Some heading Atlas has not printed before`
])("nor one it does not know: %s", statement => {
    expect(outside(statement)).toEqual([statement]);
    expect(unknownStatements([statement, `DROP TABLE "public"."crm_customers"`])).toEqual([statement]);
});

it("knows every statement of the plans Atlas was seen to print", () => {
    const dir = path.join(__dirname, "fixtures", "atlas-dry-run");
    const statements = fs.readdirSync(dir).flatMap(name => extractPlanStatements(fs.readFileSync(path.join(dir, name), "utf8")));
    expect(statements.length).toBeGreaterThan(20);
    expect(unknownStatements(statements)).toEqual([]);
});

it("leaves out of the plan the types nothing declared uses", () => {
    expect(unusedTypeExcludes(objects, ["public.notes"], DESIRED).sort()).toEqual(["public.crm_status", "public.crm_unused"]);
});

it("says which declared table or type cannot be made, because its name is another thing's", () => {
    const desired = `${DESIRED}\nCREATE TYPE "public"."crm_customers" AS ENUM ('a');\nCREATE TABLE "public"."crm_status" ();`;
    expect(takenNames(objects, ["public.notes", "blog.posts", "public.crm_status"], desired)).toEqual([
        "The table public.crm_status cannot be made: the database has a type of that name, and a table brings a type of its own name.",
        "The type public.crm_customers cannot be made: the database has a table or view of that name, and that brings a type of its own name."
    ]);
    expect(takenNames(objects, ["public.notes", "blog.posts"], DESIRED)).toEqual([]);
});
