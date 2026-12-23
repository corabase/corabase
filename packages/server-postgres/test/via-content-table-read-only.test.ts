import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

/**
 * A `via` is written only through a table that holds the links and nothing else.
 *
 * Any two-step to-many chain was writable, and writing one deletes the middle
 * table's rows for what is left out. `products.orders` over `order_items`
 * deleted order lines with their quantities, and `authors.reviews` over
 * `posts` deleted the posts: `PATCH authors/1 { reviews: [] }` answered 200.
 */
const orders: AnyTableDef = defineTable("orders", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const products: AnyTableDef = defineTable("products", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: {
        orders: rel.via(() => orders, {
            steps: [
                { table: "order_items", on: { from: "id", to: "product_id" } },
                { table: "orders", on: { from: "order_id", to: "id" } }
            ]
        }),
        // The same table as a junction: it links, and its lines are written by hand.
        linkedOrders: rel.manyToMany(() => orders, { through: "order_items", sourceKey: "product_id", targetKey: "order_id" })
    },
    rls: "admin-only"
});
const orderItems: AnyTableDef = defineTable("order_items", {
    columns: { id: col.serial().primaryKey(), product_id: col.integer(), order_id: col.integer(), quantity: col.integer().notNull() },
    rls: "admin-only"
});
const authors: AnyTableDef = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: {
        reviews: rel.via(() => reviews, {
            steps: [
                { table: "posts", on: { from: "id", to: "author_id" } },
                { table: "reviews", on: { from: "id", to: "post_id" } }
            ]
        }),
        friends: rel.via(() => authors, {
            steps: [
                { table: "friendships", on: { from: "id", to: "author_id" } },
                { table: "authors", on: { from: "friend_id", to: "id" } }
            ]
        })
    },
    rls: "admin-only"
});
const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.serial().primaryKey(), author_id: col.integer(), title: col.text().default("untitled") },
    rls: "admin-only"
});
const reviews: AnyTableDef = defineTable("reviews", {
    columns: { id: col.integer().primaryKey(), post_id: col.integer() },
    relations: {
        // The reviewed post's key is this table's own: nothing on `posts` to write.
        post: rel.via(() => posts, { cardinality: "one", steps: [{ table: "posts", on: { from: "post_id", to: "id" } }] })
    },
    rls: "admin-only"
});
const friendships: AnyTableDef = defineTable("friendships", {
    columns: {
        id: col.serial().primaryKey(),
        author_id: col.integer().notNull(),
        friend_id: col.integer().notNull(),
        created_at: col.timestamp({ withTimezone: true }).onCreateNow()
    },
    rls: "admin-only"
});

let stand: PgliteStand;

beforeEach(async () => {
    stand = await pgliteStand([orders, products, orderItems, authors, posts, reviews, friendships], `
        INSERT INTO orders (id) VALUES (1), (2);
        INSERT INTO products (id, name) VALUES (1, 'Lamp');
        INSERT INTO order_items (product_id, order_id, quantity) VALUES (1, 1, 5), (1, 2, 7);
        INSERT INTO authors (id, name) VALUES (1, 'Ada'), (2, 'Bo'), (3, 'Cy');
        INSERT INTO posts (author_id) VALUES (1), (1);
        INSERT INTO reviews (id, post_id) VALUES (1, 1), (2, 2);
        INSERT INTO friendships (author_id, friend_id) VALUES (1, 2);
    `);
});

afterEach(() => stand.close());

const refused = (field: string) => expect.objectContaining({ code: "RELATION_NOT_WRITABLE", message: expect.stringContaining(`'${field}'`) });

describe("a to-many via over a table with content", () => {
    it("is refused, and the order lines stay", async () => {
        for (const orderIds of [[1], [1, 2], []]) {
            const answer = await stand.rest(ADMIN, "products/1", "PATCH", { orders: orderIds });
            expect(answer.status).toBe(400);
            expect(answer.body.error).toEqual(refused("orders"));
            expect(answer.body.error?.message).toContain("'order_items'");
        }
        expect(await stand.rows("SELECT order_id, quantity FROM order_items ORDER BY id"))
            .toEqual([{ order_id: 1, quantity: 5 }, { order_id: 2, quantity: 7 }]);
    });

    it("is refused where the far end holds the key, on a create too", async () => {
        expect((await stand.rest(ADMIN, "authors/1", "PATCH", { reviews: [] })).body.error).toEqual(refused("reviews"));
        expect((await stand.rest(ADMIN, "authors", "POST", { id: 9, reviews: [2] })).body.error).toEqual(refused("reviews"));
        expect(await stand.rows("SELECT id FROM posts")).toHaveLength(2);
        expect(await stand.rows("SELECT id FROM authors WHERE id = 9")).toEqual([]);
        expect(await stand.rows("SELECT post_id FROM reviews ORDER BY id")).toEqual([{ post_id: 1 }, { post_id: 2 }]);
    });

    it("is still read", async () => {
        const answer = await stand.rest(ADMIN, "products/1?include=orders", "GET");
        expect(answer.body.orders).toEqual([expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 2 })]);
    });
});

describe("a to-one via that joins to the target's primary key", () => {
    it("is refused: it would write that key", async () => {
        expect((await stand.rest(ADMIN, "reviews/1", "PATCH", { post: 2 })).body.error).toEqual(refused("post"));
        expect(await stand.rows("SELECT id FROM posts ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }]);
    });
});

describe("a to-many via over a table of links", () => {
    it("is written, between rows of one table too, and a kept link keeps its row", async () => {
        const [kept] = await stand.rows("SELECT id, created_at FROM friendships");
        expect((await stand.rest(ADMIN, "authors/1", "PATCH", { friends: [2, 3] })).status).toBe(200);
        const rows = await stand.rows("SELECT id, author_id, friend_id, created_at FROM friendships ORDER BY friend_id");
        expect(rows).toEqual([
            { ...kept, author_id: 1, friend_id: 2 },
            { id: expect.any(Number), author_id: 1, friend_id: 3, created_at: expect.anything() }
        ]);
        expect((await stand.rest(ADMIN, "authors/1", "PATCH", { friends: [3] })).status).toBe(200);
        expect(await stand.rows("SELECT friend_id FROM friendships")).toEqual([{ friend_id: 3 }]);
    });
});

describe("a manyToMany over a declared table with content", () => {
    it("keeps the rows of the links it keeps", async () => {
        expect((await stand.rest(ADMIN, "products/1", "PATCH", { linkedOrders: [1, 2] })).status).toBe(200);
        expect((await stand.rest(ADMIN, "products/1", "PATCH", { linkedOrders: [2] })).status).toBe(200);
        expect(await stand.rows("SELECT order_id, quantity FROM order_items")).toEqual([{ order_id: 2, quantity: 7 }]);
    });
});
