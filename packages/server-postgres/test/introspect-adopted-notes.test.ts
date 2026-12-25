/**
 * What a table definition has no word for is said when a database is read,
 * and what is said about the push is what the push does: it leaves each of
 * these where it is (`push-kept-spellings.ts`).
 */
import { PGlite } from "@electric-sql/pglite";
import { describeOtherSchemas, describeOwnPolicyTables } from "../src/schema/introspect-db-logic";
import { otherSchemas } from "../src/schema/introspect-db-queries";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

let db: PGlite;
beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
        CREATE ROLE app_reader; CREATE DOMAIN email AS text CHECK (value LIKE '%@%');
        CREATE TABLE teams (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name varchar);
        CREATE TABLE people (id int PRIMARY KEY, mail email, code text COLLATE "C", team_id bigint REFERENCES teams (id) DEFERRABLE,
            other_id bigint REFERENCES teams (id) ON UPDATE CASCADE);
        COMMENT ON COLUMN people.code IS 'the badge';
        CREATE TABLE cities (id int PRIMARY KEY, name text); CREATE TABLE capitals (state text, PRIMARY KEY (id)) INHERITS (cities);
        CREATE TABLE notes (id int PRIMARY KEY); ALTER TABLE notes ENABLE ROW LEVEL SECURITY; CREATE POLICY read_all ON notes FOR SELECT TO app_reader USING (true);
        CREATE POLICY "a "" quote" ON notes FOR DELETE USING (id > 1);
        CREATE SEQUENCE ticket_no; CREATE UNLOGGED TABLE cache (id int PRIMARY KEY, no int DEFAULT nextval('ticket_no'), "constructor" text);
        ALTER TABLE cache ADD CONSTRAINT late CHECK (no > 0) NOT VALID; CREATE TABLE rebase_orders (id int PRIMARY KEY);
        CREATE SCHEMA hr; CREATE TABLE hr.staff (id int PRIMARY KEY); CREATE TABLE hr.posts (id int PRIMARY KEY);
        CREATE TABLE shifts (id int PRIMARY KEY, staff_id int CONSTRAINT shift_of REFERENCES hr.staff ON DELETE CASCADE);`);
});
afterAll(async () => { await db.close(); });

it("says each, and that a push leaves it", async () => {
    const { generation } = await introspectAndPlan(db);
    const said = generation.leftBehind.filter(item => item.kind === "setting").map(item => `${item.table}.${item.name}: ${item.why}`);
    for (const start of ["teams.id: the column is GENERATED ALWAYS", "people.mail: the column is of the domain email", "people.code: the column is COLLATE", "people.people_team_id_fkey: ",
        "people.COMMENT: ", `cities.INHERITS: "capitals" inherits from the table`, `capitals.INHERITS: the table inherits from "cities"`, "cache.UNLOGGED: ", "cache.no: the DEFAULT is nextval(", "cache.late: the constraint is NOT VALID"]) {
        expect(said.find(line => line.startsWith(start))).toMatch(/`db push` leaves/);
    }
    // A relation states ON UPDATE, and a varchar without a length is a text.
    expect(said).toHaveLength(11);
    expect(said.find(line => line.startsWith("rebase_orders.its name: "))).toContain("no file is written");
});

it("leaves out a policy whose name breaks its own statement, and gives its SQL", async () => {
    const { generation, file } = await introspectAndPlan(db);
    const [policy, ...more] = generation.leftBehind.filter(item => item.kind === "policy");
    expect([policy?.name, more]).toEqual(["a \" quote", []]);
    await db.exec(`DROP POLICY "a "" quote" ON notes; ${policy?.sql}`);
    expect(file("notes")).toContain("read_all");
    expect(file("notes")).not.toContain("quote");
});

it("says a foreign key into a schema that was not read, with its SQL", async () => {
    const { generation } = await introspectAndPlan(db);
    const keys = generation.leftBehind.filter(item => item.kind === "foreign key");
    expect(keys).toMatchObject([{ name: "shift_of", table: "shifts", why: expect.stringContaining("points at hr.staff") }]);
    await db.exec(`ALTER TABLE shifts DROP CONSTRAINT shift_of; ${keys[0].sql}`);
});

it("names no column what every JavaScript object has: a write that left it out stored that function", async () => {
    const { compiled } = await introspectAndPlan(db);
    const cache = compiled.find(table => table.descriptor.table === "cache");
    expect(cache?.descriptor.columns.map(column => [column.key, column.column])).toContainEqual(["constructor_2", "constructor"]);
});

it("says who reaches a table that keeps its own policies, and which schemas were not read", async () => {
    const { generation } = await introspectAndPlan(db);
    expect(generation.ownPolicies).toEqual(["notes"]);
    expect(describeOwnPolicyTables(generation.ownPolicies)).toMatch(/keep their own policies and get no others: notes\.[^]*which can be none/);
    expect(describeOwnPolicyTables([])).toBeUndefined();
    expect(describeOtherSchemas("public", await otherSchemas(queryable(db), "public"))).toContain('"hr" has 2 table(s)');
    expect(describeOtherSchemas("hr", [])).toBeUndefined();
});

it("says that a row whose key has a fraction cannot be addressed", async () => {
    const own = new PGlite();
    await own.exec("CREATE TABLE sizes (n numeric(10,2) PRIMARY KEY, v text); CREATE TABLE codes (n numeric(10,0) PRIMARY KEY, v numeric(4,2));");
    const { file } = await introspectAndPlan(own);
    expect(file("sizes")).toContain('"n" is a key that can hold a fraction');
    expect(file("codes")).not.toContain("fraction");
    await own.close();
});

it("says which role a policy needs the server to have", async () => {
    const { file } = await introspectAndPlan(db);
    expect(file("notes")).toContain("GRANT app_reader TO cora_user WITH INHERIT TRUE");
    expect(file("teams")).not.toContain("varchar with no length");
});
