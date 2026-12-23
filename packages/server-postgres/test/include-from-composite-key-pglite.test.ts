/**
 * `?include=` of a `belongsTo` from a table whose key has several columns
 * answered 200 with the relation missing: the loader refused the composite key
 * a belongs-to never needs, and the refusal was only a line in the server log.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";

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

/**
 * A numeric key with a fraction is in no address, and its row is listed all the
 * same: with its relations, which were refused as if a request had named it.
 */
describe.each([false, true])("an include from a table with a fractional key (composite: %s)", (composite) => {
    it("loads every kind of relation", async () => {
        const makers = defineTable("makers", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: [...RLS] });
        const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: [...RLS] });
        const sizes: AnyTableDef = defineTable("sizes", {
            columns: { size: col.numeric().primaryKey(), ...(composite && { unit: col.text().primaryKey() }), title: col.text() },
            relations: {
                maker: rel.belongsTo(() => makers),
                ...(!composite && {
                    parts: rel.hasMany(() => parts, { foreignKey: "size_ref" }),
                    tags: rel.manyToMany(() => tags, { through: "size_tags" })
                })
            },
            rls: [...RLS]
        });
        const parts: AnyTableDef = defineTable("parts", { columns: { id: col.integer().primaryKey(), size_ref: col.numeric() }, rls: [...RLS] });
        const own = await pgliteStand([makers, tags, sizes, parts], `
            INSERT INTO makers VALUES (1, 'acme');
            INSERT INTO sizes (size, ${composite ? "unit, " : ""}title, maker_id) VALUES (1.50, ${composite ? "'mm', " : ""}'x', 1), (-0.0000001, ${composite ? "'mm', " : ""}'y', 1);
            INSERT INTO tags VALUES (4);
            INSERT INTO parts VALUES (9, 1.5);
            ${composite ? "" : "INSERT INTO size_tags VALUES (1.5, 4)"}
        `);
        try {
            const maker = { id: 1, name: "acme" };
            const list = async (query: string) => {
                const { status, body } = await own.rest(ADMIN, `sizes?orderBy=title:asc&${query}`);
                return [status, body.data];
            };
            const key = composite ? { unit: "mm" } : {};
            expect(await list("include=maker")).toEqual([200, [
                { size: 1.5, ...key, title: "x", makerId: 1, maker }, { size: -1e-7, ...key, title: "y", makerId: 1, maker }
            ]]);
            expect(await list("fields=title&include=maker")).toEqual([200, [
                { size: 1.5, ...key, title: "x", maker }, { size: -1e-7, ...key, title: "y", maker }
            ]]);
            if (composite) return;
            expect(await list("fields=title&include=parts,tags")).toEqual([200, [
                { size: 1.5, title: "x", parts: [{ id: 9, size_ref: 1.5 }], tags: [{ id: 4 }] }, { size: -1e-7, title: "y", parts: [], tags: [] }
            ]]);
        } finally {
            await own.close();
        }
    }, 60_000);
});

/** An empty text is a key like another; its row lost every relation it was asked with, and nothing said so. */
describe.each([false, true])("an include from a row whose text key is empty (composite: %s)", (composite) => {
    it("loads every kind of relation, and says null and [] where there is none", async () => {
        const makers = defineTable("makers", { columns: { id: col.integer().primaryKey() }, rls: [...RLS] });
        const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: [...RLS] });
        const codes: AnyTableDef = defineTable("codes", {
            columns: { code: col.text().primaryKey(), ...(composite && { area: col.text().primaryKey() }), title: col.text() },
            relations: {
                maker: rel.belongsTo(() => makers),
                ...(!composite && {
                    parts: rel.hasMany(() => parts, { foreignKey: "code_ref" }),
                    tags: rel.manyToMany(() => tags, { through: "code_tags" })
                })
            },
            rls: [...RLS]
        });
        const parts: AnyTableDef = defineTable("parts", { columns: { id: col.integer().primaryKey(), code_ref: col.text() }, rls: [...RLS] });
        const own = await pgliteStand([makers, tags, codes, parts], `
            INSERT INTO makers VALUES (1);
            INSERT INTO tags VALUES (4);
            INSERT INTO codes (code, ${composite ? "area, " : ""}title, maker_id) VALUES ('', ${composite ? "'', " : ""}'x', 1), ('b', ${composite ? "'', " : ""}'y', NULL);
            INSERT INTO parts VALUES (9, '');
            ${composite ? "" : "INSERT INTO code_tags VALUES ('', 4)"}
        `);
        try {
            const { status, body } = await own.rest(ADMIN, `codes?orderBy=title:asc&fields=title&include=${composite ? "maker" : "maker,parts,tags"}`);
            const key = composite ? { area: "" } : {};
            expect([status, body.data]).toEqual([200, [
                { code: "", ...key, title: "x", maker: { id: 1 }, ...(!composite && { parts: [{ id: 9, code_ref: "" }], tags: [{ id: 4 }] }) },
                { code: "b", ...key, title: "y", maker: null, ...(!composite && { parts: [], tags: [] }) }
            ]]);
            // A page that ends on it goes on after it.
            const first = (await own.rest(ADMIN, "codes?orderBy=title:asc&limit=1")).body;
            expect(first.meta?.hasMore).toBe(true);
            const next = await own.rest(ADMIN, `codes?orderBy=title:asc&limit=1&after=${encodeURIComponent(String(first.meta?.nextCursor))}`);
            expect(next.body.data).toEqual([{ code: "b", ...key, title: "y", makerId: null }]);
        } finally {
            await own.close();
        }
    }, 60_000);
});
