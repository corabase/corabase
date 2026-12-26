/**
 * What an adopted database says its own way, `db push` keeps: the desired state
 * (`schema.sql`) is spelled as the database spells it before Atlas compares the
 * two. Held here to the catalogue: the amended `schema.sql`, run on an empty
 * database, makes the columns and keys the adopted one has.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { generatePostgresDdl } from "../src/schema/generate-postgres-ddl-logic";
import { planSchema } from "../src/schema/plan/plan-schema";
import { readLiveSpellings, withLiveSpellings } from "../src/schema/push-kept-spellings";
import { introspectAndPlan, queryable, type AdoptedDatabase } from "./helpers/adopted-database";
import { evaluateSchemaModules } from "./helpers/introspect-generation";

const open: PGlite[] = [];
const database = async (ddl: string): Promise<PGlite> => {
    const db = new PGlite();
    open.push(db);
    await db.exec(ddl);
    return db;
};
afterEach(async () => { await Promise.all(open.splice(0).map(db => db.close())); });

/** The spellings `live` has, and those a database made from the amended `schema.sql` of `compiled` has. */
async function bothSides(live: PGlite, compiled: AdoptedDatabase["compiled"], types = "") {
    const spellings = await readLiveSpellings(queryable(live));
    const desired = withLiveSpellings(generatePostgresDdl(compiled, { includePolicies: false }), planSchema(compiled, { databaseExtensions: [] }), spellings);
    const made = await readLiveSpellings(queryable(await database(`${types}\n${desired}`)));
    const only = <T extends { schema: string }>(rows: T[]) => rows.filter(row => row.schema === "public");
    return {
        desired,
        live: { columns: only(spellings.columns), keys: only(spellings.keys), comments: only(spellings.comments), unlogged: only(spellings.unlogged) },
        made: { columns: only(made.columns), keys: only(made.keys), comments: only(made.comments), unlogged: only(made.unlogged) }
    };
}

const sorted = <T extends { table: string; column?: string; name?: string }>(rows: T[]): T[] =>
    [...rows].sort((a, b) => `${a.table}.${a.column ?? a.name}`.localeCompare(`${b.table}.${b.column ?? b.name}`));

describe("the desired state of an adopted database is spelled as the database is", () => {
    it("keeps an UNLOGGED table so, with the foreign keys between two", async () => {
        const live = await database(`CREATE UNLOGGED TABLE a (id int PRIMARY KEY); CREATE UNLOGGED TABLE b (id int PRIMARY KEY, a_id int REFERENCES a); CREATE TABLE c (id int PRIMARY KEY);`);
        const { live: held, made } = await bothSides(live, (await introspectAndPlan(live)).compiled);
        expect(held.unlogged).toHaveLength(2);
        expect(sorted(made.unlogged)).toEqual(sorted(held.unlogged));
    });

    it("keeps key names, deferral, domains, lengths, collations, identities, defaults and comments", async () => {
        const types = "CREATE DOMAIN email AS text CHECK (value LIKE '%@%');";
        const live = await database(`${types}
            CREATE TABLE teams (id bigint GENERATED ALWAYS AS IDENTITY (START WITH 100 INCREMENT BY 10), prefs jsonb DEFAULT '{"b": [1, 2], "a": "it''s"}', name character varying NOT NULL, CONSTRAINT "PK_teams" PRIMARY KEY (id));
            CREATE TABLE people (
                id serial CONSTRAINT pk_people PRIMARY KEY,
                mail email NOT NULL CONSTRAINT one_mail UNIQUE,
                code text COLLATE "C" DEFAULT 'x',
                balance numeric(10,2) NOT NULL DEFAULT 0.00,
                made_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                team_id bigint NOT NULL,
                CONSTRAINT fk_rails_1a2b FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED);
            CREATE TABLE seats (row_no int, seat_no int, CONSTRAINT pk_seats PRIMARY KEY (row_no, seat_no));
            COMMENT ON TABLE people IS 'who''s in';
            COMMENT ON COLUMN people.code IS 'the badge';`);
        const { compiled } = await introspectAndPlan(live);
        const both = await bothSides(live, compiled, types);
        expect(sorted(both.made.columns)).toEqual(sorted(both.live.columns));
        expect(sorted(both.made.keys)).toEqual(sorted(both.live.keys));
        expect(both.made.comments).toEqual(both.live.comments);
    });

    it("counts on from the sequence the column has", async () => {
        const live = await database(`
            CREATE TABLE before (id serial PRIMARY KEY, v text); ALTER TABLE before RENAME TO after;
            CREATE TABLE "Post" (id bigserial PRIMARY KEY, v text);`);
        const compiled = compileSchema(evaluateSchemaModules(["after", "Post"].map((table, at) =>
            `import { col, defineTable } from "@corabase/server/schema";\nexport const t${at} = defineTable("${table}", { columns: { id: col.${at ? "bigserial({ mode: \"number\" })" : "serial()"}.primaryKey(), v: col.text() }, rls: "admin-only" });`)));
        const { desired } = await bothSides(live, compiled, "CREATE SEQUENCE before_id_seq;");
        expect(desired).toContain(`"id" integer CONSTRAINT "before_pkey" PRIMARY KEY DEFAULT nextval('public.before_id_seq'::regclass)`);
        expect(desired).toContain("\"id\" BIGSERIAL PRIMARY KEY");
    });

    it("lets a unique index of the database stand for `.unique()`", async () => {
        const live = await database(`
            CREATE TABLE users (id serial PRIMARY KEY, email character varying NOT NULL);
            CREATE UNIQUE INDEX index_users_on_email ON users (email);`);
        const both = await bothSides(live, (await introspectAndPlan(live)).compiled);
        expect(both.desired).toMatch(/^CREATE TABLE "public"\."users"/m);
        expect(both.made.keys.map(key => key.kind)).toEqual(["primary key"]);
    });

    it("keeps a join table's own key, its other columns, its missing key and its ON UPDATE", async () => {
        const live = await database(`
            CREATE TABLE posts (id serial PRIMARY KEY, title text);
            CREATE TABLE tags (id serial PRIMARY KEY, name text);
            CREATE TABLE labels (id serial PRIMARY KEY, name text);
            CREATE TABLE post_tags (id bigserial PRIMARY KEY, post_id int NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
                tag_id int NOT NULL REFERENCES tags (id) ON DELETE CASCADE, UNIQUE (post_id, tag_id));
            CREATE TABLE "_LabelToPost" ("A" int NOT NULL, "B" int NOT NULL,
                CONSTRAINT "_LabelToPost_A_fkey" FOREIGN KEY ("A") REFERENCES labels (id) ON DELETE CASCADE ON UPDATE CASCADE,
                CONSTRAINT "_LabelToPost_B_fkey" FOREIGN KEY ("B") REFERENCES posts (id) ON DELETE CASCADE ON UPDATE CASCADE);
            CREATE UNIQUE INDEX "_LabelToPost_AB_unique" ON "_LabelToPost" ("A", "B");`);
        const { compiled, plan } = await introspectAndPlan(live);
        expect(plan.tables.filter(table => table.kind === "junction").map(table => table.table).sort()).toEqual(["_LabelToPost", "post_tags"]);
        const both = await bothSides(live, compiled);
        expect(sorted(both.made.columns)).toEqual(sorted(both.live.columns));
        // The pair's UNIQUE is nobody's to declare: left out of the plan by name.
        expect(sorted(both.made.keys)).toEqual(sorted(both.live.keys.filter(key => !key.kind.startsWith("unique"))));
    });

    it("still states what the definition can and the database does not say", async () => {
        const live = await database(`
            CREATE TABLE teams (id int PRIMARY KEY);
            CREATE TABLE people (id int PRIMARY KEY, name text, code text, n int DEFAULT 1,
                team_id int, CONSTRAINT fk_people_team FOREIGN KEY (team_id) REFERENCES teams (id));`);
        const compiled = compileSchema(evaluateSchemaModules([
            "import { col, defineTable } from \"@corabase/server/schema\";\nexport const teams = defineTable(\"teams\", { columns: { id: col.integer().primaryKey() }, rls: \"admin-only\" });",
            `import { col, defineTable, rel } from "@corabase/server/schema";
export const people = defineTable("people", {
    columns: { id: col.integer().primaryKey(), name: col.varchar({ length: 50 }), code: col.text().unique(), n: col.integer().default(2), teamId: col.integer("team_id") },
    relations: { team: rel.belongsTo(() => teams, { column: "teamId", onDelete: "cascade" }) },
    rls: "admin-only"
});
import { teams } from "./teams";`
        ]));
        const { desired } = await bothSides(live, compiled);
        expect(desired).toContain("\"name\" VARCHAR(50)");
        expect(desired).toContain("\"code\" TEXT UNIQUE");
        expect(desired).toContain("\"n\" INTEGER DEFAULT 2");
        expect(desired).toMatch(/ADD CONSTRAINT "fk_people_team" FOREIGN KEY .* ON DELETE CASCADE/);
    });

    // `search.sql` and `vector.sql` make these two, and the first is stamped with a comment by every push.
    it("states no comment on a search or vector column, which `schema.sql` does not make", async () => {
        const live = await database(`
            CREATE TABLE people (id int PRIMARY KEY, name text, face text, search_vector tsvector);
            COMMENT ON COLUMN people.name IS 'as in the passport';
            COMMENT ON COLUMN people.face IS 'from the camera';
            COMMENT ON COLUMN people.search_vector IS 'rebase:search:v1:04dc66b71d49f6f6';`);
        const compiled = compileSchema(evaluateSchemaModules([
            `import { col, defineTable } from "@corabase/server/schema";
export const people = defineTable("people", {
    columns: { id: col.integer().primaryKey(), name: col.text(), face: col.vector({ dimensions: 3 }) },
    search: { fields: ["name"] },
    rls: "admin-only"
});`
        ]));
        const schemaSql = generatePostgresDdl(compiled, { includePolicies: false, includeSearch: false, includeVector: false });
        const desired = withLiveSpellings(schemaSql, planSchema(compiled), await readLiveSpellings(queryable(live)));
        await database(desired);
        expect(desired.match(/^COMMENT .*/gm)).toEqual(["COMMENT ON COLUMN \"public\".\"people\".\"name\" IS 'as in the passport';"]);
    });

    it("states no comment on a column a join table is not made with", async () => {
        const live = await database(`
            CREATE TABLE posts (id serial PRIMARY KEY); CREATE TABLE tags (id serial PRIMARY KEY);
            CREATE TABLE posts_tags (post_id int NOT NULL REFERENCES posts (id) ON DELETE CASCADE, tag_id int NOT NULL REFERENCES tags (id) ON DELETE CASCADE, note text);
            COMMENT ON COLUMN posts_tags.post_id IS 'the post'; COMMENT ON COLUMN posts_tags.note IS 'by hand';`);
        const table = (name: string, relation: string): string => `import { col, defineTable, rel } from "@corabase/server/schema";
import { tags } from "./tags";
export const ${name} = defineTable("${name}", { columns: { id: col.serial().primaryKey() }, ${relation} rls: "admin-only" });`;
        const { desired } = await bothSides(live, compileSchema(evaluateSchemaModules([
            table("posts", 'relations: { tags: rel.manyToMany(() => tags, { through: "posts_tags", sourceKey: "post_id", targetKey: "tag_id" }) },'),
            table("tags", "").replace(/^import { tags }.*\n/m, "")
        ])));
        expect(desired.match(/^COMMENT .*/gm)).toEqual(["COMMENT ON COLUMN \"public\".\"posts_tags\".\"post_id\" IS 'the post';"]);
    });

    it("leaves a table the database does not have as it was generated", async () => {
        const made = await database("CREATE TABLE notes (id int PRIMARY KEY, body character varying)");
        const { compiled } = await introspectAndPlan(made);
        const ddl = generatePostgresDdl(compiled, { includePolicies: false });
        const empty = await readLiveSpellings(queryable(await database("SELECT 1")));
        expect(withLiveSpellings(ddl, planSchema(compiled, { databaseExtensions: [] }), empty)).toBe(ddl);
    });
});
