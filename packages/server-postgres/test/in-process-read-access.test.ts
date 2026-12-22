/**
 * The in-process SDK under a caller's identity refuses a column the caller may
 * not read wherever the request names it, as the HTTP routes do.
 */
import { col, defineTable, rel } from "@corabase/types";

import { pgliteStand, PLAIN, type PgliteStand } from "./helpers/pglite-tables-stand";

const depts = defineTable("acc_depts", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { staff: rel.hasMany(() => staff, { foreignKey: "dept_id" }) },
    rls: "admin-only"
});
const staff = defineTable("acc_staff", {
    columns: {
        id: col.integer().primaryKey(), name: col.text(), dept_id: col.integer(),
        salary: col.integer().access({ read: ["hr"] }),
        _rank: col.integer().access({ read: ["hr"] }),
        _internal: col.integer().private()
    },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([depts, staff], `
        INSERT INTO acc_depts (id, name) VALUES (1, 'a');
        INSERT INTO acc_staff (id, name, dept_id, salary, rank, internal) VALUES (1, 'x', 1, 50, 3, 3), (2, 'y', 1, 500, 1, 1), (3, 'z', 1, 70, 2, 2);
    `);
}, 300_000);
afterAll(async () => { await stand?.close(); });

const refused = { statusCode: 400, code: "FIELD_NOT_READABLE" };

describe("a sort by a column whose name starts with an underscore", () => {
    it("is refused like any other the caller may not read", async () => {
        const wage = await stand.rest(PLAIN, "acc_staff?orderBy=salary:asc");
        const rank = await stand.rest(PLAIN, "acc_staff?orderBy=_rank:asc");
        expect({ status: rank.status, code: rank.body.error?.code }).toEqual({ status: wage.status, code: wage.body.error?.code });
        const table = (await stand.sdk(PLAIN)).table("acc_staff");
        await expect(table.find({ orderBy: ["_rank", "asc"] })).rejects.toMatchObject(refused);
    });

    it("answers for a private one as for a column that is not there", async () => {
        const hidden = await stand.rest(PLAIN, "acc_staff?orderBy=_internal:asc");
        const typo = await stand.rest(PLAIN, "acc_staff?orderBy=_nothing:asc");
        expect(hidden.status).toBe(400);
        expect(JSON.stringify(hidden.body).replaceAll("_internal", "_nothing")).toBe(JSON.stringify(typo.body));
    });
});
