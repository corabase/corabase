/**
 * What a hand-written database states and a definition can say: the order of a
 * key, `ON UPDATE`, the digits of a DEFAULT, an array's element type — each
 * comes back as it is, because the next push makes the database match the file.
 */
import { PGlite } from "@electric-sql/pglite";
import { sameDecimal } from "../src/schema/introspect-tables";
import { introspectAndPlan } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

const planned = async (sql: string) => {
    await db.exec(sql);
    const adopted = await introspectAndPlan(db);
    const table = (name: string) => {
        const found = adopted.plan.tables.find(each => each.table === name);
        if (!found) throw new Error(`"${name}" is not planned`);
        return found;
    };
    const column = (name: string, columnName: string) => table(name).columns.filter(each => each.column === columnName);
    return { ...adopted, table, column };
};

it("a composite key keeps the order the database has it in", async () => {
    const { table } = await planned("CREATE TABLE reaction (post_id int, emoji text, user_id int, PRIMARY KEY (user_id, post_id, emoji));");
    expect(table("reaction").primaryKey).toEqual(["user_id", "post_id", "emoji"]);
});

it("ON UPDATE is read", async () => {
    const { file, column } = await planned(`
        CREATE TABLE author (id text PRIMARY KEY);
        CREATE TABLE book (id text PRIMARY KEY, author_id text NOT NULL REFERENCES author ON DELETE RESTRICT ON UPDATE CASCADE);`);
    expect(file("book")).toContain("onUpdate: \"cascade\"");
    expect(column("book", "author_id").map(each => each.foreignKey?.onUpdate?.toUpperCase()).filter(Boolean)).toEqual(["CASCADE"]);
});

describe("a numeric DEFAULT", () => {
    it("keeps every digit", async () => {
        const { column } = await planned(`CREATE TABLE n (id int PRIMARY KEY, a bigint DEFAULT 9007199254740993,
            b numeric(30,10) DEFAULT 12345678901234567890.123, c numeric(10,2) DEFAULT 0.00, d numeric DEFAULT -1.50);`);
        const sql = (name: string) => column("n", name)[0]?.default;
        expect(sql("a")).toMatchObject({ kind: "sql", expression: expect.stringContaining("9007199254740993") });
        expect(sql("b")).toMatchObject({ kind: "sql", expression: expect.stringContaining("12345678901234567890.123") });
        expect(sql("c")).toMatchObject({ kind: "literal", value: 0 });
        expect(sql("d")).toMatchObject({ kind: "literal", value: -1.5 });
    });

    it.each([["0.00", "0", true], ["1.50", "1.5", true], ["100", "1", false], ["-0.5", "0.5", false], ["9007199254740993", "9007199254740992", false], ["0010.10", "10.1", true]])(
        "%s and %s: one number? %s", (a, b, same) => expect(sameDecimal(a, b)).toBe(same)
    );
});

it("a DEFAULT of the empty string is that value, which a write may then send", async () => {
    const { column } = await planned("CREATE TABLE p (id int PRIMARY KEY, a text NOT NULL DEFAULT '', b varchar(20) NOT NULL DEFAULT '');");
    for (const name of ["a", "b"]) expect(column("p", name)[0]).toMatchObject({ nullable: false, default: { kind: "literal", value: "" } });
});

it("an array keeps the precision of its elements", async () => {
    const { column } = await planned("CREATE TABLE m (id int PRIMARY KEY, prices numeric(8,2)[], loose numeric[], at timestamptz(3)[]);");
    expect(column("m", "prices")[0]?.type).toEqual({ kind: "array", of: { kind: "numeric", precision: 8, scale: 2 } });
    expect(column("m", "loose")[0]?.type).toEqual({ kind: "array", of: { kind: "numeric" } });
    expect(column("m", "at")[0]?.type).toEqual({ kind: "custom", sqlType: "timestamp(3) with time zone[]" });
});

it("an enum with an empty label is the type itself, and said", async () => {
    const { column, file } = await planned("CREATE TYPE grade AS ENUM ('', 'a', 'b'); CREATE TABLE g (id int PRIMARY KEY, grade grade DEFAULT '');");
    expect(column("g", "grade")[0]?.type).toEqual({ kind: "custom", sqlType: "grade" });
    expect(file("g")).toContain("one of whose values is the empty string");
});

it("one row to one is a hasOne, and Prisma's authorId is the relation author", async () => {
    const { file, compiled } = await planned(`
        CREATE TABLE "User" (id int PRIMARY KEY);
        CREATE TABLE "Profile" (id int PRIMARY KEY, "userId" int NOT NULL UNIQUE REFERENCES "User");
        CREATE TABLE "Badge" (id int PRIMARY KEY REFERENCES "User");
        CREATE TABLE "Post" (id int PRIMARY KEY, "authorId" int REFERENCES "User", paid int REFERENCES "User");`);
    expect(file("User")).toMatch(/Profile: rel\.hasOne\(/);
    expect(file("User")).toMatch(/Badge: rel\.hasOne\(/);
    expect(file("User")).toMatch(/Post: rel\.hasMany\(/);
    const post = compiled.find(({ descriptor }) => descriptor.table === "Post")?.descriptor;
    expect(post?.relations.map(relation => relation.name)).toEqual(["author", "paidRelation"]);
});
