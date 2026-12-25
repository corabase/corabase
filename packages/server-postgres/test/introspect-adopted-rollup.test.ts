/**
 * A database Corabase has run on, introspected into a new project: what the
 * columns were declared with comes back, and the files compile.
 */
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTables, planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

/** What the boot would still do to the database, given the files introspection wrote. */
async function stillPlanned(): Promise<string[]> {
    const { compiled } = await introspectAndPlan(db);
    const { actions } = planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["public"]));
    return actions.filter(action => action.kind.includes("rollup") || action.target.includes("rollup")).map(action => `${action.kind} ${action.target}`);
}

describe("a rollup is printed with the relation it counts over", () => {
    it("when the rows point at another column than the key", async () => {
        const shelf = defineTable("shelf", {
            columns: { id: col.integer().primaryKey(), code: col.text().notNull().unique(), books: col.integer().notNull().rollup("volumes", { count: true }) },
            relations: { volumes: rel.hasMany(() => book, { foreignKey: "shelf_code", sourceKey: "code" }) },
            rls: "admin-only"
        });
        const book = defineTable("book", { columns: { id: col.integer().primaryKey(), shelfCode: col.text() }, rls: "admin-only" });
        await ensureTables(queryable(db), compileSchema([shelf, book]));

        const { file } = await introspectAndPlan(db);
        expect(file("shelf")).toContain(".rollup(\"volumes\", { count: true })");
        expect(file("shelf")).toMatch(/volumes: rel\.hasMany\(\(\) => book, \{ foreignKey: "shelf_code", sourceKey: "code" \}\)/);
        expect(await stillPlanned()).toEqual([]);
    });

    it("when the relation was declared without a foreign key in the database", async () => {
        const shelf = defineTable("shelf", {
            columns: { id: col.integer().primaryKey(), books: col.integer().notNull().rollup("volumes", { count: true }) },
            relations: { volumes: rel.hasMany(() => book) },
            rls: "admin-only"
        });
        const book = defineTable("book", { columns: { id: col.integer().primaryKey(), shelfId: col.integer() }, rls: "admin-only" });
        await ensureTables(queryable(db), compileSchema([shelf, book]));

        const { file } = await introspectAndPlan(db);
        expect(file("shelf")).toMatch(/volumes: rel\.hasMany\(\(\) => book\)/);
        expect(await stillPlanned()).toEqual([]);
    });

    it("when the rows it counts are a table of two foreign keys, which stays a table", async () => {
        const post = defineTable("post", {
            columns: { id: col.integer().primaryKey(), likes: col.integer().notNull().rollup("likedBy", { count: true }) },
            relations: { likedBy: rel.hasMany(() => like) },
            rls: "admin-only"
        });
        const person = defineTable("person", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
        const like = defineTable("post_like", {
            columns: { postId: col.integer().primaryKey(), personId: col.integer().primaryKey() },
            relations: { post: rel.belongsTo(() => post, { onDelete: "cascade" }), person: rel.belongsTo(() => person, { onDelete: "cascade" }) },
            rls: "admin-only"
        });
        await ensureTables(queryable(db), compileSchema([post, person, like]));

        const { file } = await introspectAndPlan(db);
        expect(file("post")).toContain(".rollup(\"likedBy\", { count: true })");
        expect(file("post_like")).toContain("defineTable(\"post_like\"");
        expect(await stillPlanned()).toEqual([]);
    });

    it("and is a read-only column, said so, when the table it counts is not written", async () => {
        const shelf = defineTable("shelf", {
            columns: { id: col.integer().primaryKey(), books: col.integer().notNull().rollup("volumes", { count: true }) },
            relations: { volumes: rel.hasMany(() => book) },
            rls: "admin-only"
        });
        const book = defineTable("book", { columns: { id: col.integer().primaryKey(), shelfId: col.integer() }, rls: "admin-only" });
        await ensureTables(queryable(db), compileSchema([shelf, book]));
        await db.exec("ALTER TABLE book DROP CONSTRAINT book_pkey");

        const { file } = await introspectAndPlan(db);
        expect(file("shelf")).toContain("books: col.integer().notNull().default(0).readOnly()");
        expect(file("shelf")).toMatch(/"books" is kept by triggers on public\.book, which has no file here/);
    });
});
