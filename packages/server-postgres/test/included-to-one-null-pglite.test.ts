import { expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { PLAIN, pgliteStand } from "./helpers/pglite-tables-stand";

/**
 * What the row types say of an included to-one: it may be null, a required
 * link's too. The key is there; the row it points at is not this caller's to
 * see, or was soft-deleted.
 */
it("a required link reads as null where its row is hidden from the caller, or soft-deleted", async () => {
    const owners: AnyTableDef = defineTable("owners", {
        columns: { id: col.integer().primaryKey(), hidden: col.boolean().notNull() },
        rls: [{ operation: "select", using: "NOT {hidden}" }]
    });
    const bins: AnyTableDef = defineTable("bins", {
        columns: { id: col.integer().primaryKey(), deletedAt: col.timestamp({ withTimezone: true }) },
        softDelete: true,
        rls: [{ operation: "select", access: "authenticated" }]
    });
    const items: AnyTableDef = defineTable("items", {
        columns: { id: col.integer().primaryKey() },
        relations: { owner: rel.belongsTo(() => owners, { notNull: true }), bin: rel.belongsTo(() => bins, { notNull: true }) },
        rls: [{ operation: "select", access: "authenticated" }]
    });
    const stand = await pgliteStand([owners, bins, items], `
        INSERT INTO owners (id, hidden) VALUES (1, false), (2, true);
        INSERT INTO bins (id, deleted_at) VALUES (1, NULL), (2, now());
        INSERT INTO items (id, owner_id, bin_id) VALUES (1, 1, 1), (2, 2, 2);`, { policies: true });
    try {
        const { body } = await stand.rest(PLAIN, "items?include=owner,bin&orderBy=id:asc", "GET");
        expect(body.data).toMatchObject([
            { id: 1, owner: { id: 1 }, bin: { id: 1 } },
            { id: 2, ownerId: 2, owner: null, binId: 2, bin: null }
        ]);
        expect((await stand.rest(PLAIN, "items/2?include=owner,bin", "GET")).body).toMatchObject({ owner: null, bin: null });
    } finally {
        await stand.close();
    }
});
