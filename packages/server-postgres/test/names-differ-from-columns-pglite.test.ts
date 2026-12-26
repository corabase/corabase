/**
 * A schema whose keys are not its column names answers as one where they are.
 *
 * Two stands with the same tables, rows and requests. On one, every column has
 * the SQL name of its key. On the other it has another, and some are the key
 * of a neighbour: `title` is stored as "name" and `name` as "title". A name in
 * a relation is an SQL name, a name in a request is a key, and looking one up
 * as the other read the neighbour.
 *
 * The real routes and driver, over PGlite.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type SecurityRule } from "@corabase/types";

import { ADMIN, PLAIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const all: [SecurityRule] = [{ operation: "all", access: "authenticated" }];

describe.each(["the same", "another"])("a schema whose columns have %s name", naming => {
    /** The SQL name of the column `key`. */
    const n = (key: string, other: string) => naming === "the same" ? key : other;
    let stand: PgliteStand;

    beforeAll(async () => {
        const team = defineTable("team", {
            columns: {
                id: col.integer(n("id", "team_pk")).primaryKey(),
                code: col.text(n("code", "CodeX")).notNull().unique(),
                title: col.text(n("title", "name")),
                name: col.text(n("name", "title")),
                hidden: col.text(n("hidden", "shown")).private(),
                shown: col.text(n("shown", "hidden"))
            },
            relations: {
                people: rel.hasMany(() => person, { foreignKey: n("teamCode", "tm_code"), sourceKey: "code" }),
                lead: rel.hasOne(() => person, { foreignKey: n("leads", "ld"), sourceKey: "code" })
            },
            rls: all
        });
        const person = defineTable("person", {
            columns: {
                id: col.integer(n("id", "num")).primaryKey(),
                rank: col.integer(n("rank", "id")),
                teamId: col.integer(n("teamId", "tm")),
                teamCode: col.text(n("teamCode", "tm_code")),
                leads: col.text(n("leads", "ld")).unique(),
                pay: col.integer(n("pay", "grade")).access({ read: ["admin"], write: ["admin"] }),
                grade: col.integer(n("grade", "pay")),
                phone: col.text(n("phone", "line")).access({ read: ["admin"], mask: { kind: "redact", value: "***" } }),
                line: col.text(n("line", "phone"))
            },
            relations: {
                team: rel.belongsTo(() => team, { localKey: n("teamId", "tm") }),
                friends: rel.manyToMany(() => person, { through: "friend", sourceKey: n("a", "b"), targetKey: n("b", "a") }),
                ranked: rel.via(() => badge, { steps: [{ table: "badge", on: { from: n("rank", "id"), to: n("num", "id") } }] }),
                samePay: rel.via(() => badge, { steps: [{ table: "badge", on: { from: n("pay", "grade"), to: n("num", "id") } }] }),
                sameGrade: rel.via(() => badge, { steps: [{ table: "badge", on: { from: n("grade", "pay"), to: n("num", "id") } }] })
            },
            history: true,
            rls: all
        });
        const friend = defineTable("friend", {
            columns: { a: col.integer(n("a", "b")).primaryKey(), b: col.integer(n("b", "a")).primaryKey() },
            rls: all
        });
        const badge = defineTable("badge", {
            columns: { id: col.integer(n("id", "num")).primaryKey(), num: col.integer(n("num", "id")) },
            rls: all
        });
        stand = await pgliteStand([team, person, friend, badge], "");
        const server = await stand.sdk();
        const insert = async (table: string, rows: Row[]) => {
            for (const row of rows) await server.table(table).create(row);
        };
        await insert("team", [
            { id: 1, code: "c1", title: "Red", name: "Blue", shown: "s1" },
            { id: 2, code: "c2", title: "Blue", name: "Red", shown: "s2" }
        ]);
        await insert("person", [
            { id: 1, rank: 3, teamId: 1, teamCode: "c1", leads: "c1", pay: 10, grade: 30, phone: "p1", line: "l1" },
            { id: 2, rank: 1, teamId: 2, teamCode: "c1", leads: "c2", pay: 20, grade: 10, phone: "p2", line: "l2" },
            { id: 3, rank: 2, teamId: 2, teamCode: "c2", pay: 30, grade: 20, phone: "p3", line: "l3" }
        ]);
        await insert("badge", [{ id: 1, num: 3 }, { id: 2, num: 1 }, { id: 3, num: 2 }, { id: 4, num: 10 }, { id: 5, num: 30 }]);
        await stand.db.exec(`INSERT INTO friend ("${n("a", "b")}", "${n("b", "a")}") VALUES (1, 2)`);
    });
    afterAll(() => stand.close());

    const get = async (path: string, user = PLAIN) => {
        const { status, body } = await stand.rest(user, path);
        return status === 200 ? body : { status, code: body.error?.code };
    };
    const ids = async (path: string, user = PLAIN) => {
        const { data } = await get(path, user);
        return Array.isArray(data) ? data.map(row => row.id) : data;
    };

    describe("a relation", () => {
        it("lists by the column its sourceKey names", async () => {
            expect(await ids("team/1/people?orderBy=id")).toEqual([1, 2]);
            expect(await get("team/1/people/count")).toEqual({ count: 2 });
            expect(await ids("team/2/lead")).toEqual([2]);
        });

        it("joins on the column a step names, not the one keyed so", async () => {
            expect(await ids("person/1/ranked")).toEqual([1]);
            expect(await get("person/1?include=ranked")).toMatchObject({ ranked: [{ id: 1 }] });
        });

        it("reads and writes the junction column its keys name", async () => {
            expect(await ids("person/1/friends")).toEqual([2]);
            expect(await ids("person/2/friends")).toEqual([]);
            expect((await stand.rest(PLAIN, "person/3", "PATCH", { friends: [{ id: 1 }] })).status).toBe(200);
            expect((await get("friend?a=eq.3")).data).toEqual([{ a: 3, b: 1 }]);
        });
    });

    describe("a field of a related table in a request", () => {
        it("is the one with that key", async () => {
            expect(await ids("person?team.title=eq.Red")).toEqual([1]);
            expect(await ids("team?people.rank=eq.2")).toEqual([2]);
            expect(await ids(`team?orderBy=${encodeURIComponent("max(people.rank)")}:asc`)).toEqual([2, 1]);
        });

        it("is not a private one that is stored under its name", async () => {
            await stand.db.exec(`UPDATE team SET "${n("hidden", "shown")}" = 'secret'`);
            expect(await ids("person?team.shown=eq.secret")).toEqual([]);
            expect(await ids("person?team.shown=eq.s1")).toEqual([1]);
        });
    });

    describe("a rule on a column", () => {
        it("closes that column and not the one keyed as its SQL name", async () => {
            const { data } = await get("person?orderBy=id&limit=1");
            expect(data).toEqual([{ id: 1, rank: 3, teamId: 1, teamCode: "c1", leads: "c1", grade: 30, phone: "***", line: "l1" }]);
            expect((await get("person?grade=eq.30")).data).toHaveLength(1);
            expect((await stand.rest(PLAIN, "person/1", "PATCH", { grade: 30 })).status).toBe(200);
            expect((await stand.rest(PLAIN, "person/1", "PATCH", { pay: 30 })).status).toBe(400);
            expect((await stand.rest(ADMIN, "team/1", "PATCH", { shown: "s1" })).status).toBe(200);
        });

        it("closes the relations that read that column", async () => {
            expect(await get("person/1?include=samePay")).not.toHaveProperty("samePay");
            expect(await get("person/1?include=sameGrade")).toMatchObject({ sameGrade: [{ id: 5 }] });
        });

        it("closes it in SQL run as the caller, where it has its SQL name", async () => {
            const caller = await stand.driver.withAuth(PLAIN);
            const [row] = await caller.sql(`SELECT * FROM person WHERE "${n("id", "num")}" = 1`);
            expect(row).not.toHaveProperty(n("pay", "grade"));
            expect(row).not.toHaveProperty(n("phone", "line"));
            expect(row).toMatchObject({ [n("grade", "pay")]: 30, [n("line", "phone")]: "l1" });
        });
    });
});
