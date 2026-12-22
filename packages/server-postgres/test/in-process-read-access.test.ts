/**
 * The in-process SDK under a caller's identity refuses a column the caller may
 * not read wherever the request names it, as the HTTP routes do.
 */
import { col, defineTable, rel, type IncludeSpec } from "@corabase/types";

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

describe("a restricted column named in-process", () => {
    it("is refused in the include of findById, as in find's", async () => {
        const table = (await stand.sdk(PLAIN)).table("acc_depts");
        const include: IncludeSpec = { staff: { where: { salary: [">", 100] } } };
        await expect(table.find({ include })).rejects.toMatchObject(refused);
        await expect(table.findById(1, { include })).rejects.toMatchObject(refused);
        expect(await table.findById(1, { include: { staff: { where: { name: ["==", "y"] } } } })).toMatchObject({ staff: [{ id: 2 }] });
    });

    it("is refused in the `where` of one aggregate, as in the query's", async () => {
        const table = (await stand.sdk(PLAIN)).table("acc_staff");
        await expect(table.aggregate({ select: [{ fn: "count", as: "n", where: { salary: [">", 100] } }] })).rejects.toMatchObject(refused);
        expect(await table.aggregate({ select: [{ fn: "count", as: "n", where: { name: ["==", "y"] } }] })).toEqual([{ n: 1 }]);
    });

    it("is not refused on the server plane, which has no viewer", async () => {
        const data = await stand.sdk();
        expect(await data.table("acc_depts").findById(1, { include: { staff: { where: { salary: [">", 100] } } } })).toMatchObject({ staff: [{ id: 2 }] });
        expect(await data.table("acc_staff").aggregate({ select: [{ fn: "count", as: "n", where: { salary: [">", 100] } }] })).toEqual([{ n: 1 }]);
    });
});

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

describe("a limit that is not a number of rows", () => {
    it.each([0, -1, 1.5, Number.NaN])("%s is refused, as over HTTP", async (limit) => {
        const table = (await stand.sdk()).table("acc_staff");
        await expect(table.find({ limit })).rejects.toMatchObject({ status: 400, code: "INVALID_LIMIT" });
        const refusal = await new Promise<Error>((resolve, reject) => {
            table.listen?.({ limit }, () => reject(new Error("It served a page.")), resolve);
        });
        expect(refusal).toMatchObject({ code: "INVALID_LIMIT" });
    });
});
