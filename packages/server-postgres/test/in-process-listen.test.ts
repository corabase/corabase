/**
 * An in-process `listen` answers the query it was given: the rows, relations
 * and columns `find` returns for the same one, or a refusal.
 */
import { col, defineTable, rel, type FindParams } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const depts = defineTable("listen_depts", {
    columns: { id: col.integer().primaryKey(), name: col.text(), floor: col.integer() },
    relations: { staff: rel.hasMany(() => staff, { foreignKey: "dept_id" }) },
    rls: "admin-only"
});
const staff = defineTable("listen_staff", {
    columns: { id: col.integer().primaryKey(), dept_id: col.integer() },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([depts, staff], `
        INSERT INTO listen_depts (id, name, floor) VALUES (1, 'a', 1), (2, 'b', 1), (3, 'c', 2);
        INSERT INTO listen_staff (id, dept_id) VALUES (1, 1);
    `);
}, 300_000);
afterAll(async () => { await stand?.close(); });

/** A `where` as plain JavaScript may write it. */
const untyped = (where: string): FindParams<Row>["where"] => JSON.parse(where);

async function both(params: FindParams<Row>): Promise<{ found: Row[]; heard: Row[] }> {
    const table = (await stand.sdk(ADMIN)).table("listen_depts");
    const heard = await new Promise<Row[]>((resolve, reject) => {
        const listen = table.listen;
        if (!listen) throw new Error("This driver has no listen.");
        const stop = listen(params, page => { resolve(page.data); setTimeout(() => stop(), 0); }, reject);
    });
    return { found: (await table.find(params)).data, heard };
}

describe("an in-process listen", () => {
    it.each<[string, FindParams<Row>, number]>([
        ["a bare value in `where`", { where: untyped('{"name":"a"}') }, 1],
        ["a wire-form value in `where`", { where: untyped('{"name":"eq.a"}') }, 1],
        ["a condition in `where`", { where: { name: ["==", "a"] } }, 1],
        ["include", { include: ["staff"], orderBy: ["id", "asc"] }, 3],
        ["fields", { fields: ["id", "name"], orderBy: ["id", "asc"] }, 3],
        ["distinct", { fields: ["floor"], distinct: true, orderBy: ["floor", "asc"] }, 2]
    ])("serves what find serves for %s", async (_label, params, count) => {
        const { found, heard } = await both(params);
        expect(found).toHaveLength(count);
        expect(heard).toEqual(found);
    });

    it("refuses `after`: a subscription has no page to continue", async () => {
        const table = (await stand.sdk(ADMIN)).table("listen_depts");
        const page = await table.find({ limit: 1, orderBy: ["id", "asc"] });
        const refusal = await new Promise<Error>((resolve, reject) => {
            table.listen?.({ after: page.meta.nextCursor }, () => reject(new Error("It served a page.")), resolve);
        });
        expect(refusal).toMatchObject({ code: "CURSOR_NOT_LIVE" });
    });
});
