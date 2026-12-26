/**
 * `GET /:id?include=` and `?fields=` read the row once.
 *
 * The `ETag` is a hash of the whole row, so the route read the row whole and
 * then again as the request asked for it: the same row, by the same key, in
 * the same snapshot. The second is taken from the first.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, json, rel, type AnyTableDef } from "@corabase/types";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const OWN = [{ operation: "all", ownerField: "ownerId" }] as const;
const authors: AnyTableDef = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text(), name: col.text() },
    rls: [...OWN]
});
const columns = () => ({
    id: col.integer().primaryKey(),
    ownerId: col.text(),
    author_id: col.integer(),
    title: col.text(),
    meta: col.jsonb(json.object({}, { additional: true })),
    secret: col.text().private(),
    salary: col.integer().access({ read: ["admin"] })
});
const posts: AnyTableDef = defineTable("posts", {
    columns: columns(),
    relations: { author: rel.belongsTo(() => authors) },
    rls: [...OWN]
});
/** Its hook edits the row it is handed in place. */
const hooked: AnyTableDef = defineTable("hooked", {
    columns: columns(),
    rls: [...OWN],
    hooks: { afterRead: ({ values }) => { if (values.meta && typeof values.meta === "object") Object.assign(values.meta, { seen: String(Reflect.get(values.meta, "seen") ?? "") + "x" }); return values; } }
});

let s: PgliteStand;
let statements: string[] = [];
const ann = testUser({ uid: "ann", roles: ["user"] });
const bob = testUser({ uid: "bob", roles: ["user"] });
const reads = (table: string) => statements.filter(text => new RegExp(`^select .* from "${table}"`, "is").test(text)).length;

beforeAll(async () => {
    s = await pgliteStand([authors, posts, hooked], `
        INSERT INTO authors (id, owner_id, name) VALUES (1, 'ann', 'Ann'), (2, 'bob', 'Bob');
        INSERT INTO posts (id, owner_id, author_id, title, meta, secret, salary) VALUES (1, 'ann', 1, 'one', '{"a":1}', 's', 5), (2, 'bob', 2, 'two', '{}', 's', 5), (3, 'ann', 2, 'three', '{}', 's', 5);
        INSERT INTO hooked (id, owner_id, title, meta) VALUES (1, 'ann', 'one', '{"a":1}');
    `, { policies: true });
    const query = s.db.query.bind(s.db);
    jest.spyOn(s.db, "query").mockImplementation((text, ...rest) => { statements.push(text); return query(text, ...rest); });
});
beforeEach(() => { statements = []; });
afterAll(async () => {
    jest.restoreAllMocks();
    await s.close();
});

describe("one row, narrowed", () => {
    it("with an include, is read once and served whole", async () => {
        const { body } = await s.rest(ann, "posts/1?include=author");
        expect(body).toEqual({ id: 1, ownerId: "ann", author_id: 1, title: "one", meta: { a: 1 }, author: { id: 1, ownerId: "ann", name: "Ann" } });
        expect([reads("posts"), reads("authors")]).toEqual([1, 1]);
    });

    it("with fields, is read once and serves those fields", async () => {
        expect((await s.rest(ann, "posts/1?fields=title")).body).toEqual({ id: 1, title: "one" });
        expect(reads("posts")).toBe(1);
    });

    it("keeps a field it may not read out, and refuses one that is not there", async () => {
        const plain = await s.rest(ann, "posts/1");
        expect(Object.keys(plain.body)).not.toContain("salary");
        expect(JSON.stringify((await s.rest(ann, "posts/1?include=author")).body)).not.toMatch(/salary|secret/);
        expect((await s.rest(ann, "posts/1?fields=nope")).status).toBe(400);
        expect((await s.rest(ann, "posts/1?include=nope")).status).toBe(400);
    });

    it.each([["bob", 1], ["ann", 2], ["ann", 99]])("is the same 404 for %s, who may not read row %i", async (uid, id) => {
        const user = uid === "ann" ? ann : bob;
        expect((await s.rest(user, `posts/${id}?include=author`)).status).toBe(404);
        expect((await s.rest(user, `posts/${id}?fields=title`)).status).toBe(404);
        expect(reads("posts")).toBe(2);
    });

    it("holds the related row to its own rules", async () => {
        expect((await s.rest(ann, "posts/3?include=author")).body).toMatchObject({ id: 3, author: null });
    });

    it("is read again where an `afterRead` may edit the first", async () => {
        expect((await s.rest(ann, "hooked/1?fields=meta")).body).toEqual({ id: 1, meta: { a: 1, seen: "x" } });
        expect(reads("hooked")).toBe(2);
    });
});
