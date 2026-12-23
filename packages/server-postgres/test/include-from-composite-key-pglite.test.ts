/**
 * `?include=` of a `belongsTo` from a table whose key has several columns
 * answered 200 with the relation missing: the loader refused the composite key
 * a belongs-to never needs, and the refusal was only a line in the server log.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from "@jest/globals";
import { col, defineTable, rel } from "@corabase/types";

import { RelationService } from "../src/services/RelationService";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;
const docs = defineTable("docs", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    relations: { notes: rel.hasMany(() => notes, { foreignKey: "doc_id" }) },
    rls: [...RLS]
});
const notes = defineTable("notes", {
    columns: { docId: col.integer().primaryKey(), lang: col.text().primaryKey(), reviewId: col.integer() },
    relations: { doc: rel.belongsTo(() => docs, { localKey: "doc_id" }), review: rel.belongsTo(() => docs, { localKey: "review_id" }) },
    rls: [...RLS]
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([docs, notes], `
        INSERT INTO docs VALUES (1, 'one'), (2, 'two');
        INSERT INTO notes (doc_id, lang, review_id) VALUES (1, 'en', 2), (1, 'es', NULL), (2, 'en', 1);
    `);
}, 60_000);
afterAll(async () => { await s.close(); });

const BY_KEY = `orderBy=${encodeURIComponent(JSON.stringify([{ field: "docId" }, { field: "lang" }]))}`;
const one = { id: 1, title: "one" };
const two = { id: 2, title: "two" };
const get = async (path: string) => {
    const { status, body } = await s.rest(ADMIN, path);
    expect([path, status]).toEqual([path, 200]);
    return body;
};

describe("an include from a table with a composite key", () => {
    it("loads each row's own belongs-to", async () => {
        expect((await get(`notes?include=doc,review&${BY_KEY}`)).data).toEqual([
            { docId: 1, lang: "en", reviewId: 2, doc: one, review: two },
            { docId: 1, lang: "es", reviewId: null, doc: one, review: null },
            { docId: 2, lang: "en", reviewId: 1, doc: two, review: one }
        ]);
        expect(await get("notes/1:::en?include=review")).toEqual({ docId: 1, lang: "en", reviewId: 2, review: two });
        expect((await get("docs/1?include=notes.review")).notes).toEqual([
            { docId: 1, lang: "en", reviewId: 2, review: two }, { docId: 1, lang: "es", reviewId: null, review: null }
        ]);
    });

    it("reads the keys the rows do not carry", async () => {
        expect((await get(`notes?include=review&fields=lang&${BY_KEY}`)).data?.map(row => row.review)).toEqual([two, null, one]);
    });

    it("fails the read when a relation cannot be loaded", async () => {
        const spy = jest.spyOn(RelationService.prototype, "batchFetchRelatedEntitiesMany")
            .mockRejectedValueOnce(new Error("cannot load notes"));
        try {
            expect((await s.rest(ADMIN, "docs?include=notes")).status).toBe(500);
        } finally {
            spy.mockRestore();
        }
    });
});
