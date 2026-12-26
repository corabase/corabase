/**
 * An upsert answers with the row its conflict target matched, so naming a
 * column as the target asks whose value it is. A column the caller may not
 * read is refused there as it is in a filter, on every door.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineTable } from "@corabase/types";

import { testUser } from "./helpers/spg-b-fixtures";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const HR = testUser({ uid: "hr", roles: ["hr"] });
const people = defineTable("people", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        email: col.text().unique(),
        badge: col.text().unique().access({ read: ["hr"] }),
        pin: col.text().unique().private()
    },
    indexes: [{ columns: ["name", "badge"], unique: true }],
    rls: [{ operations: ["select", "insert", "update", "delete"], access: "public" }]
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([people], "INSERT INTO people VALUES (1, 'Ada', 'ada@x.io', 'B-7', '1111'), (2, 'Bea', 'bea@x.io', 'B-8', '2222');");
}, 60_000);
afterAll(async () => { await s.close(); });

const doors = (user: typeof PLAIN, target: string[], values: Record<string, unknown>): [string, () => Promise<{ code?: string; answer: unknown }>][] => {
    const rest = async (path: string, body: unknown) => {
        const { body: answer } = await s.rest(user, path, "POST", body);
        return { code: answer.error?.code, answer };
    };
    return [
        ["?onConflict=", () => rest(`people?onConflict=${target.join(",")}`, values)],
        ["/bulk", () => rest("people/bulk", { rows: [values], upsert: true, onConflict: target })],
        ["_batch", () => rest("_batch", { operations: [{ op: "upsert", table: "people", onConflict: target, values }] })],
        ["the in-process SDK", async () => {
            const data = await s.sdk(user);
            return data.people.upsert(values, { onConflict: target }).then(
                (answer: unknown) => ({ answer }),
                (error: { code?: string; message: string }) => ({ code: error.code, answer: error.message })
            );
        }]
    ];
};

describe("an upsert's conflict target", () => {
    it.each(["badge", "name,badge"])("refuses %s, which the caller may not read", async (target) => {
        for (const [door, ask] of doors(PLAIN, target.split(","), { name: "Bea", badge: "B-8" })) {
            const { code, answer } = await ask();
            expect([door, code]).toEqual([door, "FIELD_NOT_READABLE"]);
            expect(JSON.stringify(answer)).not.toContain("bea@x.io");
        }
    });

    it("answers a private one as no column, and an admin as before", async () => {
        for (const [door, ask] of doors(PLAIN, ["pin"], { name: "x" })) expect([door, (await ask()).code]).toEqual([door, "INVALID_CONFLICT_TARGET"]);
        for (const [door, ask] of doors(ADMIN, ["pin"], { id: 1 })) expect([door, (await ask()).code]).not.toEqual([door, "INVALID_CONFLICT_TARGET"]);
    });

    it("takes one the caller may read", async () => {
        for (const [door, ask] of doors(HR, ["badge"], { badge: "B-8" })) expect([door, (await ask()).code]).toEqual([door, undefined]);
        for (const [door, ask] of doors(PLAIN, ["email"], { email: "bea@x.io" })) expect([door, (await ask()).code]).toEqual([door, undefined]);
        const trusted = await s.sdk();
        expect(await trusted.people.upsert({ badge: "B-8", name: "Bea" }, { onConflict: ["badge"] })).toMatchObject({ id: 2 });
    });

    it("is not offered in the error for another", async () => {
        const { body } = await s.rest(PLAIN, "people?onConflict=name", "POST", { name: "x" });
        expect(body.error).toMatchObject({ code: "INVALID_CONFLICT_TARGET", details: { available: [["id"], ["email"]] } });
    });
});
