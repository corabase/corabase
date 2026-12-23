/** An id that names no row is the caller's 404, not a fault of the server's to log with a stack. */
import { afterAll, beforeAll, expect, it, jest } from "@jest/globals";
import { logger } from "@corabase/server";
import { col, defineTable } from "@corabase/types";
import { logger as routesLogger } from "../../server/src/utils/logger";
import { ADMIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([defineTable("notes", { columns: { id: col.integer().primaryKey(), title: col.text() }, rls: "admin-only" })], "INSERT INTO notes VALUES (1, 'a')");
});
afterAll(() => s.close());

it.each<[name: string, method: string, path: string, body: Row]>([
    ["a bulk update", "PATCH", "notes/bulk", { updates: [{ id: 1, data: { title: "b" } }, { id: 9, data: { title: "b" } }] }],
    ["a bulk delete", "POST", "notes/bulk/delete", { ids: [1, 9] }],
    ["a batch", "POST", "_batch", { operations: [{ op: "update", table: "notes", id: 9, values: { title: "b" } }] }]
])("%s that names a row that is not there logs no error", async (_name, method, path, body) => {
    const errors = [logger, routesLogger].map(each => jest.spyOn(each, "error").mockImplementation(() => undefined));
    const answer = await s.rest(ADMIN, path, method, body);
    expect(answer).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND", message: expect.stringContaining("9") } } });
    expect(errors.flatMap(spy => spy.mock.calls)).toEqual([]);
});
