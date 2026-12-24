/**
 * An include's `fields` reaches the `SELECT`.
 *
 * `include={"posts":{"fields":["title"]}}` read every column of every related
 * row, a long `body` included, decoded it and then dropped it. What is served
 * is the same rows with the same fields, under the same row rules, for each
 * kind of relation and each form of its read.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef, type User } from "@corabase/types";
import { pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const OWN = [{ operation: "all", ownerField: "ownerId" }] as const;
const READ = [{ operation: "select", using: "true" }] as const;
/** The column nobody asks for. */
const body = () => col.text();

const tags: AnyTableDef = defineTable("tags", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text(), name: col.text(), body: body(), secret: col.text().private() },
    rls: [...OWN]
});
const authors: AnyTableDef = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text(), name: col.text(), body: body() },
    relations: { posts: rel.hasMany(() => posts), profile: rel.hasOne(() => profiles) },
    rls: [...READ]
});
const profiles: AnyTableDef = defineTable("profiles", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text(), author_id: col.integer(), name: col.text(), body: body() },
    relations: { author: rel.belongsTo(() => authors, { column: "author_id" }) },
    rls: [...OWN]
});
const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text(), author_id: col.integer(), name: col.text(), body: body() },
    relations: { author: rel.belongsTo(() => authors, { column: "author_id" }), tags: rel.manyToMany(() => tags) },
    rls: [...OWN]
});

let s: PgliteStand;
let statements: string[] = [];
const ann = testUser({ uid: "ann", roles: ["user"] });
const bob = testUser({ uid: "bob", roles: ["user"] });

beforeAll(async () => {
    s = await pgliteStand([tags, authors, profiles, posts], `
        INSERT INTO authors (id, owner_id, name, body) VALUES (1, 'ann', 'Ann', 'long'), (2, 'bob', 'Bob', 'long');
        INSERT INTO profiles (id, owner_id, author_id, name, body) VALUES (1, 'ann', 1, 'p1', 'long'), (2, 'bob', 2, 'p2', 'long');
        INSERT INTO posts (id, owner_id, author_id, name, body)
            SELECT i, CASE WHEN i % 3 = 0 THEN 'bob' ELSE 'ann' END, 1 + i % 2, 'post ' || i, 'long' FROM generate_series(1, 12) i;
        INSERT INTO tags (id, owner_id, name, body, secret) SELECT i, CASE WHEN i % 2 = 0 THEN 'bob' ELSE 'ann' END, 'tag ' || i, 'long', 'hidden' FROM generate_series(1, 4) i;
        INSERT INTO posts_tags SELECT p, t FROM generate_series(1, 12) p, generate_series(1, 4) t;
    `, { policies: true });
    const query = s.db.query.bind(s.db);
    jest.spyOn(s.db, "query").mockImplementation((text, ...rest) => { statements.push(text); return query(text, ...rest); });
});
afterAll(async () => {
    jest.restoreAllMocks();
    await s.close();
});

async function list(user: User, table: string, include: unknown): Promise<Row[]> {
    statements = [];
    const answer = await s.rest(user, `${table}?count=none&fields=id&orderBy=id:asc&include=${encodeURIComponent(JSON.stringify(include))}`);
    expect([answer.status, answer.body.error]).toEqual([200, undefined]);
    return answer.body.data ?? [];
}

const CASES: [string, string, string, Row][] = [
    ["belongsTo", "posts", "author", {}],
    ["hasOne", "authors", "profile", {}],
    ["hasMany", "authors", "posts", {}],
    ["hasMany, ordered", "authors", "posts", { orderBy: "id:desc" }],
    ["hasMany, limited", "authors", "posts", { orderBy: "id:desc", limit: 2 }],
    ["hasMany, limited and counted", "authors", "posts", { orderBy: "id:desc", limit: 2, count: true }],
    ["manyToMany", "posts", "tags", {}],
    ["manyToMany, limited", "posts", "tags", { orderBy: "id:desc", limit: 1 }],
    ["manyToMany, limited and counted", "posts", "tags", { orderBy: "id:desc", limit: 1, count: true }]
];

describe.each(CASES)("%s", (_kind, table, relation, options) => {
    it.each([["ann", ann], ["bob", bob]])("serves %s the fields asked for, and reads no other column", async (_uid, user) => {
        const whole = await list(user, table, { [relation]: options });
        expect(statements.some(text => /"body"/.test(text))).toBe(true);

        const narrow = await list(user, table, { [relation]: { ...options, fields: ["name"] } });
        expect(statements.filter(text => /"body"|"secret"/.test(text))).toEqual([]);

        const pick = (row: unknown) => {
            if (row === null) return null;
            const { id, name } = row as Row;
            return { id, name };
        };
        expect(narrow).toEqual(whole.map(row => ({
            ...row,
            [relation]: Array.isArray(row[relation]) ? row[relation].map(pick) : pick(row[relation])
        })));
        expect(JSON.stringify(narrow)).toContain("\"name\"");
    });
});

it("an include below one that names its fields still finds its rows", async () => {
    const nested = { posts: { fields: ["name"], orderBy: "id:asc", limit: 2, include: { tags: { fields: ["name"], orderBy: "id:asc" }, author: { fields: ["name"] } } } };
    const [first] = await list(ann, "authors", nested);
    expect(first.posts).toEqual([2, 4].map(id => ({
        id, name: `post ${id}`, author: { id: 1, name: "Ann" }, tags: [{ id: 1, name: "tag 1" }, { id: 3, name: "tag 3" }]
    })));
});
