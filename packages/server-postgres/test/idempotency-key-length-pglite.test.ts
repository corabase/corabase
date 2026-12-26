/**
 * An `Idempotency-Key` more than the database can keep is refused. Written
 * without it, the second sending of the write would be made again.
 */
import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { randomBytes } from "node:crypto";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), title: col.text() }, rls: "admin-only"
});

let s: PgliteStand;
beforeEach(async () => { s = await pgliteStand([notes], "INSERT INTO notes (title) VALUES ('first')"); });
afterEach(() => s.close());

/** Random, so the database cannot compress it into fitting. */
const keyOf = (length: number) => randomBytes(length).toString("base64url").slice(0, length);
const send = (key: string, path: string, method: string, body?: unknown) => s.rest(ADMIN, path, method, body, { "Idempotency-Key": key });

it.each<[string, string, string, unknown?]>([
    ["a create", "notes", "POST", { title: "again" }],
    ["an update", "notes/1", "PATCH", { title: "again" }],
    ["a delete", "notes/1", "DELETE", undefined],
    ["a bulk create", "notes/bulk", "POST", { rows: [{ title: "again" }] }],
    ["a batch", "_batch", "POST", { operations: [{ op: "delete", table: "notes", id: 1 }] }]
])("refuses %s whose key is too long to keep, before anything is written", async (_name, path, method, body) => {
    const { status, body: answer } = await send(keyOf(4000), path, method, body);
    expect({ status, code: answer.error?.code }).toEqual({ status: 400, code: "IDEMPOTENCY_KEY_TOO_LONG" });
    expect(answer.error?.message).toContain("255");
    expect(await s.rows("SELECT title FROM notes")).toEqual([{ title: "first" }]);
});

it.each([255, 2000])("keeps a key of %s characters, and writes once", async (length) => {
    const key = keyOf(length);
    const first = await send(key, "notes", "POST", { title: "once" });
    expect(first.status).toBe(201);
    expect(await send(key, "notes", "POST", { title: "once" })).toEqual(first);
    expect(await s.rows("SELECT title FROM notes ORDER BY id")).toEqual([{ title: "first" }, { title: "once" }]);
});
