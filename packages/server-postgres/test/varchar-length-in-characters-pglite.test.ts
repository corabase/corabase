/**
 * `varchar(n)` holds n characters, as Postgres counts them: an emoji is one.
 * The API counted UTF-16 units, where it is two, and refused text the column
 * takes. A `validate({ max })` counts as JavaScript does, in the API and in
 * the CHECK it creates.
 */
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const EMOJI = "😀";
let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([defineTable("codes", {
        columns: {
            id: col.integer().primaryKey(),
            name: col.varchar({ length: 12 }),
            pin: col.char({ length: 4 }),
            short: col.text().validate({ max: 12 }),
            both: col.varchar({ length: 40 }).validate({ max: 12 })
        },
        rls: "admin-only"
    })], "");
}, 60_000);
afterAll(async () => { await s.close(); });

it("takes as many characters as the column does", async () => {
    const row = { id: 1, name: EMOJI.repeat(12), pin: EMOJI.repeat(4) };
    expect(await s.rest(ADMIN, "codes", "POST", row)).toMatchObject({ status: 201, body: row });
});

it.each([
    ["name", EMOJI.repeat(13), "at most 12 characters long (received 13)"],
    ["pin", EMOJI.repeat(5), "at most 4 characters long (received 5)"],
    ["short", EMOJI.repeat(7), "at most 12 characters long (received 14)"],
    ["both", EMOJI.repeat(7), "at most 12 characters long (received 14)"]
])("refuses a longer %s, and says how long it was", async (field, value, message) => {
    const { status, body } = await s.rest(ADMIN, "codes", "POST", { id: 2, [field]: value });
    expect({ status, body }).toMatchObject({ status: 400, body: { error: { message: expect.stringContaining(message) } } });
});
