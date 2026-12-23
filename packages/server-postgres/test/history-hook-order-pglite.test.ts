/**
 * What `afterSave` and `afterDelete` write to the same row is a later change
 * than the write they follow, and its entry follows that write's. A write such
 * a hook refuses leaves no entry, wherever entries are written.
 */
import { afterEach, expect, it } from "@jest/globals";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable } from "@corabase/types";
import { HistoryService } from "../src/history/HistoryService";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

let refusing: string | undefined;
const notes = defineTable("notes", {
    columns: { slug: col.text().primaryKey(), body: col.text() },
    history: true,
    rls: [{ operation: "all", access: "public" }],
    hooks: {
        afterSave: async ({ status, id, values, context }) => {
            if (values.body === refusing) throw new Error("refused");
            if (status === "new") await context.data.table("notes").update(id, { body: `${String(values.body)}, by hook` });
        },
        afterDelete: async ({ id, values, context }) => {
            if (refusing === "delete") throw new Error("refused");
            if (values.body !== "again, by hook") await context.data.table("notes").create({ slug: String(id), body: "again" });
        }
    }
});

let s: PgliteStand;
afterEach(async () => { refusing = undefined; await s.close(); });

const entries = async () => (await s.rows("SELECT action, \"values\"->>'body' AS body FROM cora.entity_history ORDER BY updated_at"))
    .map(row => `${String(row.action)}: ${String(row.body)}`);

it("records a write before what its hooks write to the row", async () => {
    s = await pgliteStand([notes], "", { policies: true });
    const user = await s.driver.withAuth(testUser({ uid: "ann", roles: ["user"] }));
    await user.save({ path: "notes", values: { slug: "a", body: "first" }, status: "new" });
    await user.delete({ row: { id: "a", path: "notes" } });
    expect(await entries()).toEqual(["create: first", "update: first, by hook", "delete: first, by hook", "create: again", "update: again, by hook"]);
    const life = await s.driver.historyService!.fetchHistory("notes", "a", { life: { inTrash: false } });
    expect(life.data.map(entry => entry.values?.body)).toEqual(["again, by hook", "again"]);
});

it("leaves no entry for a write a hook refuses", async () => {
    s = await pgliteStand([notes], "INSERT INTO notes VALUES ('a', 'kept')", { policies: true });
    const user = await s.driver.withAuth(testUser({ uid: "ann", roles: ["user"] }));
    refusing = "no";
    await expect(user.save({ path: "notes", values: { slug: "b", body: "no" }, status: "new" })).rejects.toThrow("refused");
    await expect(user.save({ path: "notes", id: "a", values: { body: "no" }, status: "existing" })).rejects.toThrow("refused");
    refusing = "delete";
    await expect(user.delete({ row: { id: "a", path: "notes" } })).rejects.toThrow("refused");
    expect(await entries()).toEqual([]);
    expect(await s.rows("SELECT * FROM notes")).toEqual([{ slug: "a", body: "kept" }]);
});

it("leaves none either where entries commit on their own", async () => {
    s = await pgliteStand([notes], "INSERT INTO notes VALUES ('a', 'kept')");
    // Another database stands for the pool: what goes there is not undone with the write.
    const pool = new PGlite();
    await pool.exec("CREATE SCHEMA cora; CREATE TABLE cora.entity_history (id text DEFAULT gen_random_uuid()::text, table_name text, entity_id text, action text, changed_fields text[], \"values\" jsonb, previous_values jsonb, updated_by text, updated_at timestamptz)");
    const history = new HistoryService(pgliteNodePg(pool), undefined, { inTransaction: false, pruneOnRecord: false });
    const driver = new PostgresBackendDriver(s.driver.db, s.realtime, s.registry, undefined, undefined, history);
    refusing = "no";
    await expect(driver.save({ path: "notes", id: "a", values: { body: "no" }, status: "existing" })).rejects.toThrow("refused");
    refusing = "delete";
    await expect(driver.delete({ row: { id: "a", path: "notes" } })).rejects.toThrow("refused");
    expect((await pool.query("SELECT action FROM cora.entity_history")).rows).toEqual([]);
    refusing = undefined;
    await driver.save({ path: "notes", id: "a", values: { body: "yes" }, status: "existing" });
    expect((await pool.query("SELECT action FROM cora.entity_history")).rows).toEqual([{ action: "update" }]);
    await pool.close();
});
