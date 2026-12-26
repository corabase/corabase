/**
 * `recordingOutcome` on a connection that is not pipelined: what records a
 * write's outcome commits with it, as the connection's owner.
 *
 * The pipelined path is `e2e/idempotency-outcome-e2e.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, type DataDriver, type OutcomeStatement } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const items = defineTable("items", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    rls: "admin-only"
});

let stand: PgliteStand;
let user: DataDriver;

beforeEach(async () => {
    // Out of the request role's reach, as the framework's own tables are.
    stand = await pgliteStand([items], `
        CREATE TABLE outcomes (answer jsonb, by text DEFAULT current_user);
        REVOKE ALL ON outcomes FROM PUBLIC;
    `);
    user = await stand.driver.withAuth(ADMIN);
});
afterEach(() => stand.close());

const keep = (answer: string): OutcomeStatement => ({ sql: "INSERT INTO outcomes (answer) VALUES ($1::jsonb)", params: [answer] });
const save = (driver: DataDriver | undefined, id: number) =>
    driver!.save({ path: "items", values: { id, title: "t" }, status: "new" });
const stored = async () => ({
    items: (await stand.rows("SELECT id FROM items ORDER BY id")).map(row => row.id),
    outcomes: (await stand.rows("SELECT answer FROM outcomes")).map(row => row.answer)
});

describe("recordingOutcome", () => {
    it("records what the write resolves to, once, as the owner", async () => {
        const recording = user.recordingOutcome!(stand.driver, written => [keep(JSON.stringify(written))]);
        await save(recording, 1);
        await save(recording, 2);
        expect(await stored()).toEqual({ items: [1, 2], outcomes: [expect.objectContaining({ id: 1, title: "t" })] });
        expect((await stand.rows("SELECT by = current_user AS owner FROM outcomes"))[0].owner).toBe(true);
    });

    it("tries the next statement only for a value the database refuses", async () => {
        await save(user.recordingOutcome!(stand.driver, () => [keep("\"\\u0000\""), keep("\"less\"")]), 1);
        expect(await stored()).toEqual({ items: [1], outcomes: ["less"] });
    });

    it("undoes the write when its outcome cannot be recorded", async () => {
        const missing = { sql: "INSERT INTO nowhere VALUES (1)", params: [] };
        await expect(save(user.recordingOutcome!(stand.driver, () => [missing, keep("\"less\"")]), 1)).rejects.toThrow();
        expect(await stored()).toEqual({ items: [], outcomes: [] });
    });

    it("is not offered for a driver on another database", async () => {
        const other = await pgliteStand([items], "");
        try {
            expect(user.recordingOutcome!(other.driver, () => [])).toBeUndefined();
        } finally {
            await other.close();
        }
    });
});

describe("an Idempotency-Key taken over while its write ran", () => {
    it("undoes the write, and says a retry is doing it", async () => {
        // Taken over by the write itself, the one connection there is being its own.
        await stand.rows(`CREATE FUNCTION take_over() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
            UPDATE cora.idempotency_keys SET created_at = created_at - INTERVAL '2 minutes' WHERE key = 'overtaken'; RETURN NEW; END $$`);
        await stand.rows("CREATE TRIGGER take_over AFTER INSERT ON items FOR EACH ROW EXECUTE FUNCTION take_over()");
        const send = (id: number, key: string) => stand.rest(ADMIN, "items", "POST", { id, title: "t" }, { "Idempotency-Key": key });

        expect(await send(1, "kept")).toMatchObject({ status: 201 });
        expect(await send(2, "overtaken")).toMatchObject({ status: 409, body: { error: { code: "IDEMPOTENCY_KEY_IN_PROGRESS" } } });
        expect((await stored()).items).toEqual([1]);
    });
});
