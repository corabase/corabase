/**
 * Linking a row keyed on several columns names that row by its whole key.
 *
 * A `hasMany`, a `hasOne` and a to-one `via` all write the link on the target
 * row. Matched on the key's first column alone, linking `o:::1` re-pointed
 * every row of `o` — other parents' children included.
 */
import { compileSchema } from "@corabase/common";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const id = () => col.integer().primaryKey().generatedByDefaultAsIdentity();

const authors: AnyTableDef = defineTable("authors", {
    columns: { id: id(), name: col.text() },
    relations: {
        lines: rel.hasMany(() => lines, { foreignKey: "author_id" }),
        badge: rel.hasOne(() => badges, { foreignKey: "author_id" })
    },
    rls: "admin-only"
});
const lines: AnyTableDef = defineTable("lines", {
    columns: { org: col.text().primaryKey(), no: col.integer().primaryKey(), author_id: col.integer() },
    rls: "admin-only"
});
const badges: AnyTableDef = defineTable("badges", {
    columns: { org: col.text().primaryKey(), no: col.integer().primaryKey(), author_id: col.integer() },
    rls: "admin-only"
});
/** Keyed on two columns, and joined to a profile through `person`. */
const seats: AnyTableDef = defineTable("seats", {
    columns: { hall: col.text().primaryKey(), no: col.integer().primaryKey(), person: col.integer() },
    relations: {
        profile: rel.via(() => profiles, {
            cardinality: "one",
            steps: [{ table: "profiles", on: { from: "person", to: "person" } }]
        }),
        // Through the key's second column, and through one that is no key.
        tags: rel.via(() => tags, {
            steps: [
                { table: "seat_tags", on: { from: "no", to: "seat_no" } },
                { table: "tags", on: { from: "tag_id", to: "id" } }
            ]
        }),
        labels: rel.via(() => tags, {
            steps: [
                { table: "seat_labels", on: { from: "person", to: "seat_person" } },
                { table: "tags", on: { from: "tag_name", to: "name" } }
            ]
        })
    },
    rls: "admin-only"
});
const tags: AnyTableDef = defineTable("tags", {
    columns: { id: id(), name: col.text() },
    rls: "admin-only"
});
const seatTags: AnyTableDef = defineTable("seat_tags", {
    columns: { seat_no: col.integer().primaryKey(), tag_id: col.integer().primaryKey() },
    rls: "admin-only"
});
const seatLabels: AnyTableDef = defineTable("seat_labels", {
    columns: { seat_person: col.integer().primaryKey(), tag_name: col.text().primaryKey() },
    rls: "admin-only"
});
const profiles: AnyTableDef = defineTable("profiles", {
    columns: { org: col.text().primaryKey(), no: col.integer().primaryKey(), person: col.integer() },
    rls: "admin-only"
});

let stand: PgliteStand;

beforeEach(async () => {
    stand = await pgliteStand([authors, lines, badges, seats, profiles, tags, seatTags, seatLabels], `
        INSERT INTO authors (name) VALUES ('Ada'), ('Bo');
        INSERT INTO lines (org, no, author_id) VALUES ('o', 1, NULL), ('o', 2, 2), ('o', 3, 1), ('o', 4, 1), ('p', 1, 2);
        INSERT INTO badges (org, no, author_id) VALUES ('o', 1, NULL), ('o', 2, 2), ('p', 1, 1);
        INSERT INTO seats (hall, no, person) VALUES ('h', 1, 11), ('h', 2, 22);
        INSERT INTO profiles (org, no, person) VALUES ('o', 1, NULL), ('o', 2, 22), ('p', 1, 11);
        INSERT INTO tags (name) VALUES ('red'), ('blue');
        INSERT INTO seat_tags (seat_no, tag_id) VALUES (1, 1), (2, 1);
        INSERT INTO seat_labels (seat_person, tag_name) VALUES (11, 'red'), (22, 'red');
    `);
});

afterEach(() => stand.close());

/** `table`'s links as `{ "org/no": value }`. */
const links = async (table: string, column: string) => Object.fromEntries(
    (await stand.rows(`SELECT org, no, ${column} AS link FROM ${table} ORDER BY org, no`)).map(row => [`${row.org}/${row.no}`, row.link])
);

describe("linking a row with a composite key", () => {
    it("points a hasMany at the named rows only, and unlinks the ones left out", async () => {
        const answer = await stand.rest(ADMIN, "authors/1", "PATCH", { lines: ["o:::1", "o:::3"] });
        expect(answer.status).toBe(200);
        expect(await links("lines", "author_id")).toEqual({ "o/1": 1, "o/2": 2, "o/3": 1, "o/4": null, "p/1": 2 });
    });

    it("points a hasOne at the named row only", async () => {
        const answer = await stand.rest(ADMIN, "authors/1", "PATCH", { badge: "o:::1" });
        expect(answer.status).toBe(200);
        expect(await links("badges", "author_id")).toEqual({ "o/1": 1, "o/2": 2, "p/1": null });
    });

    it("points a to-one via at the named row only, from the named row only", async () => {
        const answer = await stand.rest(ADMIN, "seats/h:::1", "PATCH", { profile: "o:::1" });
        expect(answer.status).toBe(200);
        expect(await links("profiles", "person")).toEqual({ "o/1": 11, "o/2": 22, "p/1": null });
    });

    it("reads the joining value of a to-one via from its own row, not a sibling's", async () => {
        const answer = await stand.rest(ADMIN, "seats/h:::2", "PATCH", { profile: "o:::1" });
        expect(answer.status).toBe(200);
        expect(await links("profiles", "person")).toEqual({ "o/1": 22, "o/2": null, "p/1": 11 });
    });

    it("writes a to-many via with the columns its steps join on, not the keys' first", async () => {
        expect((await stand.rest(ADMIN, "seats/h:::1", "PATCH", { tags: [2], labels: [2] })).status).toBe(200);
        expect(await stand.rows("SELECT seat_no, tag_id FROM seat_tags ORDER BY 1, 2"))
            .toEqual([{ seat_no: 1, tag_id: 2 }, { seat_no: 2, tag_id: 1 }]);
        expect(await stand.rows("SELECT seat_person, tag_name FROM seat_labels ORDER BY 1, 2"))
            .toEqual([{ seat_person: 11, tag_name: "blue" }, { seat_person: 22, tag_name: "red" }]);
    });
});

// A junction names each end by one column, and its writes take the key's first.
it.each(["source", "target"])("a many-to-many with a composite key at its %s is refused before anything can write it", (end) => {
    const pairs: AnyTableDef = defineTable("pairs", {
        columns: { a: col.integer().primaryKey(), b: col.integer().primaryKey() },
        relations: end === "source" ? { singles: rel.manyToMany(() => singles) } : {},
        rls: "admin-only"
    });
    const singles: AnyTableDef = defineTable("singles", {
        columns: { id: id() },
        relations: end === "target" ? { pairs: rel.manyToMany(() => pairs) } : {},
        rls: "admin-only"
    });
    expect(() => compileSchema([pairs, singles])).toThrow(/A junction column is one column, and `pairs` is keyed on 2 columns together/);
});
