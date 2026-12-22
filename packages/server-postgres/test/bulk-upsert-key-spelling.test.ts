/**
 * An upsert finds the row its key names however the key is spelled.
 *
 * Postgres reads `AAAAAAAA-…` and `aaaaaaaa-…` as one uuid, and
 * `2026-01-01T00:00:00Z` and `…00.000Z` as one instant. Matching the rows a
 * statement returned to the ones sent, or the stored row to the key that
 * found it, by their text takes the same row for another one.
 */
import { col, defineTable } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const seen: string[] = [];
const columns = () => ({
    id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
    code: col.uuid().unique(),
    at: col.timestamp({ withTimezone: true }).unique(),
    v: col.integer()
});
const plain = defineTable("spell_plain", { columns: columns(), rls: "admin-only" });
const hooked = defineTable("spell_hooked", {
    columns: columns(),
    history: true,
    hooks: { beforeSave: ({ values, status }) => { seen.push(status); return values; } },
    rls: "admin-only"
});

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const C = "cccccccc-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([plain, hooked], `
        CREATE TABLE spell_audit (n serial, op text);
        CREATE FUNCTION spell_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN INSERT INTO spell_audit (op) VALUES (TG_OP); RETURN NEW; END $$;
        CREATE TRIGGER audit AFTER INSERT OR UPDATE ON spell_plain FOR EACH ROW EXECUTE FUNCTION spell_audit();
    `);
}, 300_000);
afterAll(async () => { await stand?.close(); });
beforeEach(async () => {
    seen.length = 0;
    await stand.db.exec(`
        TRUNCATE spell_plain, spell_hooked, spell_audit, cora.entity_history RESTART IDENTITY;
        INSERT INTO spell_plain (code, v) VALUES ('${A}', 1), ('${B}', 1);
        INSERT INTO spell_hooked (code, at, v) VALUES ('${A}', '2026-01-01T00:00:00Z', 1);
        TRUNCATE spell_audit;
    `);
});

const bulk = (body: Record<string, unknown>) => stand.rest(ADMIN, "spell_plain/bulk", "POST", { upsert: true, ...body });
const audit = async () => (await stand.rows("SELECT op FROM spell_audit ORDER BY n")).map(row => row.op);

describe("a bulk upsert whose keys are spelled another way than stored", () => {
    it("writes each row once", async () => {
        const { status, body } = await bulk({ rows: [{ code: A.toUpperCase(), v: 2 }, { code: B.toUpperCase(), v: 3 }], onConflict: ["code"] });
        expect(status).toBeLessThan(300);
        expect(body.data).toMatchObject([{ code: A, v: 2 }, { code: B, v: 3 }]);
        expect(await audit()).toEqual(["UPDATE", "UPDATE"]);
    });

    it("answers with the rows ignoreDuplicates inserted", async () => {
        const { body } = await bulk({ rows: [{ code: A.toUpperCase(), v: 9 }, { code: C.toUpperCase(), v: 9 }], onConflict: ["code"], ignoreDuplicates: true });
        expect(body.data).toMatchObject([{ code: C, v: 9 }]);
        expect(body.meta).toMatchObject({ written: 1 });
        expect(await audit()).toEqual(["INSERT"]);
    });

    it("answers with the instants ignoreDuplicates inserted", async () => {
        await stand.db.exec("UPDATE spell_plain SET at = '2026-02-01T00:00:00Z' WHERE id = 1; TRUNCATE spell_audit");
        const { body } = await bulk({ rows: [{ at: "2026-02-01T00:00:00Z", v: 9 }, { at: "2026-02-02T00:00:00Z", v: 9 }], onConflict: ["at"], ignoreDuplicates: true });
        expect(body.data).toHaveLength(1);
        expect(body.data).toMatchObject([{ v: 9 }]);
    });

    it("answers with the rows its `where` let it update", async () => {
        await stand.db.exec("UPDATE spell_plain SET v = 8 WHERE id = 2; TRUNCATE spell_audit");
        const { body } = await bulk({ rows: [{ code: A.toUpperCase(), v: 7 }, { code: B.toUpperCase(), v: 7 }], onConflict: ["code"], where: { v: ["<", 5] } });
        expect(body.data).toMatchObject([{ code: A, v: 7 }]);
        expect(await audit()).toEqual(["UPDATE"]);
    });

    it("keeps the later of one key spelled two ways in one batch", async () => {
        const { body } = await bulk({ rows: [{ code: A, v: 4 }, { code: A.toUpperCase(), v: 5 }], onConflict: ["code"] });
        expect(body.data).toHaveLength(2);
        expect(await stand.rows("SELECT v FROM spell_plain WHERE id = 1")).toEqual([{ v: 5 }]);
    });
});

describe("a single upsert whose key is spelled another way than stored", () => {
    it.each([
        ["code", A.toUpperCase()],
        ["at", "2026-01-01T00:00:00Z"]
    ])("is an update of the stored row, for its hook and for history (%s)", async (field, value) => {
        const data = await stand.sdk(ADMIN);
        await data.table("spell_hooked").upsert({ [field]: value, v: 2 }, { onConflict: [field] });
        expect(seen).toEqual(["existing"]);
        expect(await stand.rows("SELECT v FROM spell_hooked")).toEqual([{ v: 2 }]);
        const history = await stand.rows("SELECT action FROM cora.entity_history WHERE table_name LIKE '%spell_hooked'");
        expect(history).toEqual([{ action: "update" }]);
    });
});
