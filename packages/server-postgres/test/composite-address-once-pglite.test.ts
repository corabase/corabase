/**
 * Two rows never share an address: a composite key whose text holds colons is
 * read, changed, deleted and announced as its own row, not as the neighbour
 * its joined parts would spell.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { buildCompositeId } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const pairs = defineTable("pairs", {
    columns: { a: col.text().primaryKey(), b: col.text().primaryKey(), v: col.text() },
    history: true,
    rls: "admin-only"
});

const KEYS = [["a", ":b"], ["a:", "b"], ["a:::b", "c"], ["a", "b:::c"], ["~1", "x"], ["a~1:", "b"], [":", ":"], ["plain", "key"]];
const address = ([a, b]: string[]) => buildCompositeId({ a, b }, [{ fieldName: "a", type: "string" }, { fieldName: "b", type: "string" }]);

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([pairs], "");
    for (const [a, b] of KEYS) await s.db.query("INSERT INTO pairs VALUES ($1, $2, 'seed')", [a, b]);
});
afterAll(() => s.close());

describe("a composite key that holds colons", () => {
    it.each(KEYS)("(%s, %s) is addressed as itself", async (a, b) => {
        const at = `pairs/${encodeURIComponent(address([a, b]))}`;
        expect((await s.rest(ADMIN, at)).body).toEqual({ a, b, v: "seed" });

        const mark = `${a}|${b}`;
        expect((await s.rest(ADMIN, at, "PATCH", { v: mark })).body).toEqual({ a, b, v: mark });
        expect(await s.rows(`SELECT a, b FROM pairs WHERE v <> 'seed'`)).toEqual([{ a, b }]);
        await s.rest(ADMIN, at, "PATCH", { v: "seed" });
    });

    it("is what a subscription to that row hears", async () => {
        const heard: unknown[] = [];
        const stop = s.driver.listenOne!({ path: "pairs", id: address(["a:", "b"]), onUpdate: row => heard.push(row) });
        const settle = () => new Promise(resolve => setTimeout(resolve, 300));
        await settle();
        await s.rest(ADMIN, `pairs/${encodeURIComponent(address(["a", ":b"]))}`, "PATCH", { v: "other" });
        await s.rest(ADMIN, `pairs/${encodeURIComponent(address(["a:", "b"]))}`, "PATCH", { v: "mine" });
        await settle();
        stop();
        expect(heard.at(-1)).toMatchObject({ a: "a:", b: "b", v: "mine" });
        expect(heard).not.toContainEqual(expect.objectContaining({ v: "other" }));
        await s.db.exec("UPDATE pairs SET v = 'seed'");
    });

    it("is deleted alone", async () => {
        for (const [i, key] of KEYS.entries()) {
            expect((await s.rest(ADMIN, `pairs/${encodeURIComponent(address(key))}`, "DELETE")).status).toBe(204);
            expect((await s.rows("SELECT a, b FROM pairs")).map(row => [row.a, row.b]).sort()).toEqual(KEYS.slice(i + 1).sort());
        }
    });
});
