/**
 * A nested path under a row the caller's policies hide answers as one under a
 * row that is not there, with soft delete on the parent or without it: a
 * parent in the trash is asked for in a statement its policies apply to, and
 * only that one hid it.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, policy, rel, type AnyTableDef, type SecurityRule } from "@corabase/types";

import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const everyone = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;
const cases = (softDelete: boolean): AnyTableDef[] => {
    const parents: AnyTableDef = defineTable("cases", {
        columns: { id: col.integer().primaryKey(), owner: col.text(), ...(softDelete && { deleted_at: col.timestamp({ withTimezone: true }) }) },
        ...(softDelete && { softDelete: { field: "deleted_at" } }),
        relations: { notes: rel.hasMany(() => notes, { foreignKey: "case_id" }) },
        rls: [{ operation: "all", ownerField: "owner" }]
    });
    const notes: AnyTableDef = defineTable("notes", {
        columns: { id: col.integer().primaryKey(), case_id: col.integer(), body: col.text() },
        rls: [...everyone]
    });
    return [parents, notes];
};

describe.each([false, true])("under a parent its policies hide (soft delete: %s)", (softDelete) => {
    let s: PgliteStand;
    beforeAll(async () => {
        s = await pgliteStand(cases(softDelete), `
            INSERT INTO cases (id, owner) VALUES (1, '${ADMIN.uid}'), (2, '${PLAIN.uid}');
            INSERT INTO notes VALUES (1, 1, 'theirs'), (2, 2, 'mine');
        `, { policies: true });
    }, 60_000);
    afterAll(async () => { await s.close(); });

    it("lists, counts and reads nothing, as under a missing one", async () => {
        for (const parent of [1, 99]) {
            expect((await s.rest(PLAIN, `cases/${parent}`)).status).toBe(404);
            expect((await s.rest(PLAIN, `cases/${parent}/notes`)).body.data).toEqual([]);
            expect((await s.rest(PLAIN, `cases/${parent}/notes/1`)).status).toBe(404);
        }
        expect((await s.rest(PLAIN, "cases/2/notes")).body.data).toEqual([{ id: 2, case_id: 2, body: "mine" }]);
        expect((await s.rest(ADMIN, "cases/1/notes")).body.data).toHaveLength(1);
    });

    const create = (user: typeof PLAIN, parent: number) => s.rest(user, `cases/${parent}/notes`, "POST", { id: 3, body: "x" });

    it("writes nothing there", async () => {
        const [hidden, missing] = [await create(PLAIN, 1), await create(PLAIN, 99)];
        expect(hidden.status).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(hidden)).toBe(JSON.stringify(missing).replaceAll("99", "1"));
        expect((await create(PLAIN, 2)).status).toBe(201);
        expect(await s.rows("SELECT id, case_id FROM notes ORDER BY id")).toEqual([
            { id: 1, case_id: 1 }, { id: 2, case_id: 2 }, { id: 3, case_id: 2 }
        ]);
    });
});

/** Each hides row 1, by a rule that also says `access: "public"` or beside one that does. */
const writes = { operations: ["insert", "update", "delete"], access: "public" } as const;
const hiding: Record<string, [SecurityRule, ...SecurityRule[]]> = {
    a_condition: [{ operation: "select", access: "public", condition: policy.compare(policy.field("status"), "eq", policy.literal("published")) }, writes],
    roles: [{ operation: "select", access: "public", roles: ["staff"] }, writes],
    pg_roles: [{ operation: "select", access: "public", pgRoles: ["cora_admin"] }, writes],
    public_writes: [{ operation: "select", using: "status = 'published'" }, writes]
};

describe.each(Object.keys(hiding))("under a parent hidden by %s", (name) => {
    it("lists nothing and writes nothing, as under a missing one", async () => {
        const parents: AnyTableDef = defineTable("cases", {
            columns: { id: col.integer().primaryKey(), status: col.text() },
            relations: { notes: rel.hasMany(() => notes, { foreignKey: "case_id" }) },
            rls: hiding[name]
        });
        const notes: AnyTableDef = defineTable("notes", {
            columns: { id: col.integer().primaryKey(), case_id: col.integer(), body: col.text() }, rls: [...everyone]
        });
        const s = await pgliteStand([parents, notes], "INSERT INTO cases VALUES (1, 'draft'), (2, 'published'); INSERT INTO notes VALUES (1, 1, 'secret'), (2, 2, 'news')", { policies: true });
        try {
            expect((await s.rest(PLAIN, "cases/1")).status).toBe(404);
            for (const parent of [1, 99]) {
                expect((await s.rest(PLAIN, `cases/${parent}/notes`)).body.data).toEqual([]);
                expect((await s.rest(PLAIN, `cases/${parent}/notes`, "POST", { id: 5, body: "x" })).status).toBeGreaterThanOrEqual(400);
            }
            // The published one is read by whoever its rule lets.
            const shown = (await s.rest(PLAIN, "cases/2")).status === 200;
            expect((await s.rest(PLAIN, "cases/2/notes")).body.data).toHaveLength(shown ? 1 : 0);
            expect(shown).toBe(!name.endsWith("roles"));
        } finally {
            await s.close();
        }
    }, 60_000);
});

/** Written in a SQL file, beside rules that let everybody read every row. */
describe("under a parent hidden by a policy no table declares", () => {
    it("lists nothing and writes nothing, as under a missing one", async () => {
        const parents: AnyTableDef = defineTable("cases", {
            columns: { id: col.integer().primaryKey(), status: col.text() },
            relations: { notes: rel.hasMany(() => notes, { foreignKey: "case_id" }) },
            rls: [...everyone]
        });
        const notes: AnyTableDef = defineTable("notes", {
            columns: { id: col.integer().primaryKey(), case_id: col.integer(), body: col.text() }, rls: [...everyone]
        });
        const s = await pgliteStand([parents, notes], `
            INSERT INTO cases VALUES (1, 'draft'), (2, 'published'); INSERT INTO notes VALUES (1, 1, 'secret'), (2, 2, 'news');
            CREATE POLICY by_hand ON cases AS RESTRICTIVE FOR SELECT USING (status = 'published');
        `, { policies: true });
        try {
            expect((await s.rest(PLAIN, "cases/1")).status).toBe(404);
            for (const parent of [1, 99]) {
                expect((await s.rest(PLAIN, `cases/${parent}/notes`)).body.data).toEqual([]);
                expect((await s.rest(PLAIN, `cases/${parent}/notes/1`)).status).toBe(404);
                expect((await s.rest(PLAIN, `cases/${parent}/notes`, "POST", { id: 5, body: "x" })).status).toBeGreaterThanOrEqual(400);
            }
            expect((await s.rest(PLAIN, "cases/2/notes")).body.data).toEqual([{ id: 2, case_id: 2, body: "news" }]);
        } finally {
            await s.close();
        }
    }, 60_000);
});
