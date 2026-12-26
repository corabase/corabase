/**
 * A bulk write whose COMMIT ran and whose answer was lost is not written
 * again. On a driver of its own, a batch is one transaction first, and is
 * replayed row by row when the database refused it: a batch that is stored
 * already was stored twice, and answered as a success.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { writeNotServed, writeOutcomeUnknown } from "../src/lost-connection";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), title: col.text(), saves: col.integer().default(0) },
    rls: "admin-only"
});

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([notes], `
        INSERT INTO notes (title) VALUES ('a'), ('b');
        CREATE FUNCTION count_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.saves := OLD.saves + 1; RETURN NEW; END $$;
        CREATE TRIGGER count_save BEFORE UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION count_save();
    `);
});
afterEach(async () => {
    jest.restoreAllMocks();
    await s.close();
});

/** The next transaction ends with `failure`: after it committed, or in place of it. */
function loseNext(failure: Error, committed: boolean): void {
    const db = s.driver.db;
    const run = db.transaction.bind(db);
    jest.spyOn(db, "transaction").mockImplementationOnce(async (work, config) => {
        if (committed) await run(work, config);
        throw failure;
    });
}

const writes: Record<string, { run: () => Promise<unknown>; once: unknown[] }> = {
    saveMany: {
        run: () => s.driver.saveMany({ path: "notes", rows: [{ title: "c" }, { title: "d" }] }),
        once: [["a", 0], ["b", 0], ["c", 0], ["d", 0]]
    },
    updateMany: {
        run: () => s.driver.updateMany({ path: "notes", updates: [{ id: 1, values: { title: "c" } }, { id: 2, values: { title: "d" } }] }),
        once: [["c", 1], ["d", 1]]
    },
    deleteMany: { run: () => s.driver.deleteMany({ path: "notes", ids: [1, 2] }), once: [] }
};
const stored = async () => (await s.rows("SELECT title, saves FROM notes ORDER BY id")).map(row => [row.title, row.saves]);

describe.each(Object.keys(writes))("%s", (name) => {
    it("says that its outcome is not known, and writes once", async () => {
        loseNext(writeOutcomeUnknown(new Error("Connection terminated unexpectedly")), true);
        await expect(writes[name].run()).rejects.toMatchObject({ statusCode: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        expect(await stored()).toEqual(writes[name].once);
    });
});

it.each(["saveMany", "updateMany"])("%s still replays a batch known not to be stored", async (name) => {
    loseNext(writeNotServed(new Error("Connection terminated unexpectedly")), false);
    await writes[name].run();
    expect(await stored()).toEqual(writes[name].once);
});
