import { excludesBesideScratchTypes, neededScratchTypes, scratchTypesSetupSql, withoutScratchEnums, type ScratchType } from "../src/schema/scratch-types";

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
        expect(neededScratchTypes([type("enum", "email")], DECLARED, [])).toEqual([]);
    });

    it("are no enum that only shares its name with a column", () => {
        const status = type("enum", "status", { schema: "shop", onPath: false });
        const column = `CREATE TABLE "public"."items" ("status" text);`;
        expect(neededScratchTypes([status, { ...status, usedBy: [`"shop"."sales"`] }, { ...status, onPath: true }], column, [])).toEqual([]);
        expect(neededScratchTypes([status], `CREATE TABLE "public"."items" ("status" "shop"."status");`, [])).toHaveLength(1);
        expect(neededScratchTypes([{ ...status, onPath: true }], `CREATE TABLE "public"."items" ("now" status);`, [])).toHaveLength(1);
        expect(neededScratchTypes([{ ...status, usedBy: [`"public"."items"`] }], column, [])).toHaveLength(1);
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
