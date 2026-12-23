/**
 * Text is stored as it was sent, a `data:` URL too. One of
 * `application/octet-stream` was taken for bytes on any text column and
 * stored decoded, or refused by Postgres where the bytes are no UTF-8.
 */
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { col, defineTable, json } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const URL_OF_TEXT = "data:application/octet-stream;base64,aGVsbG8=";
const URL_OF_BYTES = "data:application/octet-stream;base64,/wD+";
const row = (url: string) => ({ body: url, code: url, list: [url, null], doc: { src: url }, blocks: [url] });

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([defineTable("notes", {
        columns: {
            id: col.integer().primaryKey(),
            body: col.text(),
            code: col.varchar({ length: 80 }),
            list: col.text().array(),
            doc: col.jsonb(json.object({ src: json.string() })),
            blocks: col.jsonb(json.array(json.string()))
        },
        rls: "admin-only"
    })], "");
}, 60_000);
afterAll(async () => { await s.close(); });

it.each([URL_OF_TEXT, URL_OF_BYTES])("keeps %s as text, on a create, an update and in bulk", async (url) => {
    await s.rows("DELETE FROM notes");
    expect(await s.rest(ADMIN, "notes", "POST", { id: 1, ...row(url) })).toMatchObject({ status: 201, body: row(url) });
    await s.rest(ADMIN, "notes/1", "PATCH", { body: "x", code: "x", list: [], doc: {}, blocks: [] });
    expect(await s.rest(ADMIN, "notes/1", "PATCH", row(url))).toMatchObject({ status: 200, body: row(url) });
    expect((await s.rest(ADMIN, "notes/bulk", "POST", { rows: [{ id: 2, ...row(url) }] })).status).toBeLessThan(300);
    expect(await s.rows("SELECT body, code, list, doc, blocks FROM notes ORDER BY id")).toEqual([row(url), row(url)]);
});
