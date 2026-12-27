/**
 * A table of two foreign keys, introspected: a `manyToMany` where one can say
 * all that the table does, and a table where it cannot.
 */
import { PGlite } from "@electric-sql/pglite";
import { introspectAndPlan } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

const adopt = async (sql: string) => {
    await db.exec(sql);
    return introspectAndPlan(db);
};

describe("a table of two foreign keys", () => {
    const PAIR = "CREATE TABLE a (id int PRIMARY KEY); CREATE TABLE b (id int PRIMARY KEY);";

    it("is a many-to-many that says what deleting an end does", async () => {
        const { file, generation } = await adopt(`${PAIR}
            CREATE TABLE a_b (a_id int REFERENCES a, b_id int REFERENCES b, PRIMARY KEY (a_id, b_id));`);
        expect(generation.tables.map(each => each.table)).toEqual(["a", "b"]);
        expect(file("a")).toMatch(/rel\.manyToMany\(\(\) => b, \{[^}]*onDelete: "no action"/);
    });

    it("stays a table when its two keys do not do the same", async () => {
        const { file } = await adopt(`${PAIR}
            CREATE TABLE a_b (a_id int REFERENCES a ON DELETE CASCADE, b_id int REFERENCES b, PRIMARY KEY (a_id, b_id));`);
        expect(file("a_b")).toContain("onDelete: \"cascade\"");
        expect(file("a_b")).toContain("onDelete: \"no action\"");
    });

    it("stays a table when one of them may be empty", async () => {
        const { file } = await adopt(`${PAIR}
            CREATE TABLE a_b (id int PRIMARY KEY, a_id int REFERENCES a, b_id int REFERENCES b, UNIQUE (a_id, b_id));`);
        expect(file("a_b")).toContain("defineTable(\"a_b\"");
    });

    it("says once what it leaves behind, though both ends describe it", async () => {
        const db = new PGlite();
        await db.exec(`
            CREATE TABLE groups (id int PRIMARY KEY); CREATE TABLE permissions (id int PRIMARY KEY); CREATE SEQUENCE link_no;
            CREATE TABLE group_permissions (id int PRIMARY KEY DEFAULT nextval('link_no'), group_id int NOT NULL REFERENCES groups, permission_id int NOT NULL REFERENCES permissions, UNIQUE (group_id, permission_id));`);
        const { generation } = await introspectAndPlan(db);
        expect(generation.leftBehind.filter(left => left.table === "group_permissions" && left.name === "id")).toHaveLength(1);
        await db.close();
    });
});
