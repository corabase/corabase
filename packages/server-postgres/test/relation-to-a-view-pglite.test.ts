/**
 * A relation that points at a `defineView`: the server boots with it, and a
 * filter, a sort and a count reach the view's rows by the key the view
 * declares. A view has no primary key in the catalogue, only in its
 * declaration.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineTable, defineView, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { findServedTableProtection } from "../src/security/served-table-protection";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;

const totals = defineView("song_totals", {
    query: "SELECT id AS song, plays * 2 AS doubled, 100 - id AS id FROM songs",
    columns: { song: col.integer().primaryKey(), doubled: col.integer(), id: col.integer() }
});
const labels = defineTable("song_labels", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: [...RLS] });
const songs = defineTable("songs", {
    columns: { id: col.integer().primaryKey(), plays: col.integer(), total_id: col.integer() },
    relations: {
        total: rel.belongsTo(() => totals, { localKey: "total_id", constraint: false }),
        own_total: rel.hasOne(() => totals, { foreignKey: "song" }),
        labels: rel.manyToMany(() => labels)
    },
    rls: [...RLS]
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([totals, labels, songs], `
        INSERT INTO songs (id, plays, total_id) VALUES (1, 10, 2), (2, 20, 1), (3, 30, NULL);
    `);
}, 60_000);
afterAll(async () => { await stand.close(); });

const ids = async (query: string) => {
    const { status, body } = await stand.rest(ADMIN, `songs?${query}&orderBy=id:asc`);
    expect({ status, error: body.error }).toEqual({ status: 200, error: undefined });
    return body.data?.map(row => row.id);
};

describe("a relation to a view", () => {
    it("does not stop the check of what the database protects, which plans the tables", async () => {
        const run = async (text: string) => stand.rows(text);
        const found = await findServedTableProtection(run, compileSchema([totals, labels, songs]));
        expect(found.unprotected.map(table => table.slug)).toEqual(expect.arrayContaining(["songs", "song_labels"]));
        expect(found.unprotected.map(table => table.slug)).not.toContain("song_totals");
    });

    it("nor does a relation to a table the database does not have yet", async () => {
        const all = compileSchema([totals, labels, songs]);
        const present = all.filter(table => table.descriptor.slug !== "song_labels");
        const found = await findServedTableProtection(async text => stand.rows(text), present, { schema: all });
        expect(found.unprotected.map(table => table.slug)).toEqual(["songs"]);
    });

    it("filters by a column of the view's row, found by the view's declared key", async () => {
        expect(await ids("total.doubled=eq.40")).toEqual([1]);
        expect(await ids("total.doubled=lt.100")).toEqual([1, 2]);
        expect(await ids("own_total.doubled=gte.40")).toEqual([2, 3]);
        expect(await ids("own_total=eq.3")).toEqual([3]);
    });

    it("includes the row the filter matched", async () => {
        const { body } = await stand.rest(ADMIN, "songs?total.doubled=eq.40&include=total,own_total");
        expect(body.data).toMatchObject([{ id: 1, total: { song: 2, doubled: 40 }, own_total: { song: 1, doubled: 20 } }]);
    });
});
