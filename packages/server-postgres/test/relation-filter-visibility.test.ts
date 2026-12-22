/**
 * A filter, a count and a sort through a relation reach the related rows an
 * `include` of it serves, and no others.
 *
 * `beforeQuery` and soft delete hide a target row from `include`, from a
 * nested listing and from a direct read. A subquery over the target that
 * skips them answers questions about rows the caller may not see, one
 * predicate at a time: `?order.code=like.SECRET%`.
 */
import { col, defineTable, rel, type FilterCondition, type FilterValues, type LogicalCondition } from "@corabase/types";

import { pgliteStand, PLAIN, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

let hookRuns = 0;
const and = (condition: FilterCondition): LogicalCondition => ({ type: "and", conditions: [condition] });

/** The caller's own orders; the server plane has no caller and sees them all. */
const orders = defineTable("vis_orders", {
    columns: {
        id: col.integer().primaryKey(),
        owner: col.text(),
        code: col.text(),
        amount: col.integer()
    },
    relations: { items: rel.hasMany(() => items, { foreignKey: "order_id" }) },
    hooks: {
        beforeQuery: ({ context }) => {
            hookRuns += 1;
            return context.user ? { filter: { owner: ["==", context.user.uid] } } : undefined;
        }
    },
    rls: "admin-only"
});
const items = defineTable("vis_items", {
    columns: { id: col.integer().primaryKey(), name: col.text(), order_id: col.integer() },
    relations: { order: rel.belongsTo(() => orders, { localKey: "order_id" }) },
    rls: "admin-only"
});
/** Both hooks filter through a relation to the other table. */
const teams = defineTable("vis_teams", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { members: rel.hasMany(() => members, { foreignKey: "team_id" }) },
    hooks: { beforeQuery: ({ context }) => context.user ? { logical: and({ column: "members.uid", operator: "==", value: context.user.uid }) } : undefined },
    rls: "admin-only"
});
const members = defineTable("vis_members", {
    columns: {
        id: col.integer().primaryKey(), uid: col.text(), team_id: col.integer(),
        deleted_at: col.timestamp({ withTimezone: true })
    },
    softDelete: { field: "deleted_at" },
    relations: { team: rel.belongsTo(() => teams, { localKey: "team_id" }) },
    hooks: { beforeQuery: ({ context }) => context.user ? { logical: and({ column: "team.name", operator: "!=", value: "locked" }) } : undefined },
    rls: "admin-only"
});
const authors = defineTable("vis_authors", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: {
        posts: rel.hasMany(() => posts, { foreignKey: "author_id" }),
        orders: rel.manyToMany(() => orders, { through: "vis_author_orders", sourceKey: "author_id", targetKey: "order_id" })
    },
    rls: "admin-only"
});
const posts = defineTable("vis_posts", {
    columns: {
        id: col.integer().primaryKey(), title: col.text(), author_id: col.integer(),
        deleted_at: col.timestamp({ withTimezone: true })
    },
    softDelete: { field: "deleted_at" },
    rls: "admin-only"
});

const SEED = `
    INSERT INTO vis_orders (id, owner, code, amount) VALUES (1, 'plain', 'A', 10), (2, 'someone', 'SECRET', 900);
    INSERT INTO vis_items (id, name, order_id) VALUES (1, 'mine', 1), (2, 'theirs', 2);
    INSERT INTO vis_teams (id, name) VALUES (1, 'open'), (2, 'left'), (3, 'locked');
    INSERT INTO vis_members (id, uid, team_id, deleted_at) VALUES
        (1, 'plain', 1, NULL), (2, 'plain', 2, now()), (3, 'plain', 3, NULL), (4, 'other', 2, NULL);
    INSERT INTO vis_authors (id, name) VALUES (1, 'live'), (2, 'trashed');
    INSERT INTO vis_posts (id, title, author_id, deleted_at) VALUES (1, 'kept', 1, NULL), (2, 'gone', 2, now()), (3, 'gone too', 2, now());
    INSERT INTO vis_author_orders (author_id, order_id) VALUES (1, 1), (2, 2);
`;

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([orders, items, teams, members, authors, posts], SEED);
}, 300_000);
afterAll(async () => { await stand?.close(); });

const ids = (rows: Row[] | undefined) => (rows ?? []).map(row => row.id);
const list = async (path: string) => {
    const { status, body } = await stand.rest(PLAIN, path);
    expect({ status, error: body.error }).toEqual({ status: 200, error: undefined });
    return ids(body.data);
};

describe("a relation reaches the rows its include serves", () => {
    it("does not filter by a column of a row the target's beforeQuery hides", async () => {
        const { body } = await stand.rest(PLAIN, "vis_items?include=order&orderBy=id:asc");
        expect((body.data ?? []).map(row => row.order)).toEqual([expect.objectContaining({ id: 1 }), null]);

        expect(await list("vis_items?order.code=like.SECRET*")).toEqual([]);
        expect(await list("vis_items?order.amount=gt.800")).toEqual([]);
        expect(await list("vis_items?order.code=eq.A")).toEqual([1]);
        expect(await list("vis_items?or=(order.amount.gt.800,name.eq.mine)")).toEqual([1]);
    });

    it("counts and aggregates by the same rule", async () => {
        const count = await stand.rest(PLAIN, "vis_items/count?order.code=eq.SECRET");
        expect(count.body).toMatchObject({ count: 0 });

        const data = await stand.sdk(PLAIN);
        const where: FilterValues<string> = { "order.code": ["==", "SECRET"] };
        expect(await data.table("vis_items").aggregate({
            select: [{ fn: "count", as: "matching", where }, { fn: "count", as: "every" }]
        })).toEqual([{ matching: 0, every: 2 }]);
        expect(await data.table("vis_items").aggregate({ select: [{ fn: "count", as: "n" }], where })).toEqual([{ n: 0 }]);
    });

    it("writes no row a hidden related row chose", async () => {
        const data = await stand.sdk(PLAIN);
        expect(await data.table("vis_items").updateWhere({ where: { "order.code": ["==", "SECRET"] } }, { name: "x" })).toEqual([]);
        expect(await data.table("vis_items").deleteWhere({ where: { "order.code": ["==", "SECRET"] } })).toBe(0);
        expect(await stand.rows("SELECT name FROM vis_items ORDER BY id")).toEqual([{ name: "mine" }, { name: "theirs" }]);
    });

    it("narrows the filter of an include by the relation it goes through", async () => {
        const data = await stand.sdk(PLAIN);
        const rows = await data.table("vis_orders").find({ include: { items: { where: { "order.amount": [">", 0] } } } });
        expect(rows.data).toMatchObject([{ id: 1, items: [{ id: 1 }] }]);
    });

    it("sees a hidden row of a many-to-many as not linked", async () => {
        expect(await list("vis_authors?orders=eq.2")).toEqual([]);
        expect(await list("vis_authors?orders=eq.1")).toEqual([1]);
        expect(await list("vis_authors?orders=isnull.true")).toEqual([2]);
        expect(await list("vis_authors?orders.code=eq.SECRET")).toEqual([]);
        expect(await list("vis_authors?orders.code=eq.A")).toEqual([1]);
    });

    it("sorts by an aggregate over the visible rows only, first page and next", async () => {
        // Item 2's order is hidden, so it has no amount: last.
        expect(await list("vis_items?orderBy=max(order.amount):desc:last")).toEqual([1, 2]);
        const first = await stand.rest(PLAIN, "vis_items?orderBy=max(order.amount):desc:last&limit=1");
        const after = encodeURIComponent(first.body.meta?.nextCursor ?? "");
        expect(await list(`vis_items?orderBy=max(order.amount):desc:last&limit=1&after=${after}`)).toEqual([2]);
    });

    it("does not reach a row in the trash", async () => {
        expect(await list("vis_authors?posts.title=eq.gone")).toEqual([]);
        expect(await list("vis_authors?posts=eq.2")).toEqual([]);
        expect(await list("vis_authors?posts=isnull.true")).toEqual([2]);
        expect(await list("vis_authors?orderBy=count(posts):desc")).toEqual([1, 2]);
    });

    it("lets two hooks filter through each other's tables, without a trashed row granting anything", async () => {
        // A hook's own filter is the server's rule: the target's hook does not
        // run for it, so the two do not call each other for ever.
        expect(await list("vis_teams?orderBy=id:asc")).toEqual([1, 3]);
        expect(await list("vis_teams?members.uid=eq.plain&orderBy=id:asc")).toEqual([1]);
        const { body } = await stand.rest(PLAIN, "vis_members?include=team&orderBy=id:asc");
        expect(body.data).toMatchObject([{ id: 1, team: { id: 1 } }, { id: 4, team: null }]);
    });

    it("runs the target's hook once for a read, and only for a relation the read goes through", async () => {
        hookRuns = 0;
        await list("vis_items?name=eq.mine");
        expect(hookRuns).toBe(0);
        const data = await stand.sdk(PLAIN);
        await data.table("vis_items").find({
            where: { "order.code": ["==", "A"], "order.amount": [">", 1] },
            orderBy: ["max(order.amount)", "desc"],
            limit: 5,
            count: "none"
        });
        expect(hookRuns).toBe(1);
    });

    it("hides nothing from the server plane, whose hooks add no condition", async () => {
        const data = await stand.sdk();
        const found = await data.table("vis_items").find({ where: { "order.code": ["==", "SECRET"] } });
        expect(ids(found.data)).toEqual([2]);
    });
});
