/**
 * Linking a to-one `via` relation to a row that is not there, or not the
 * caller's to see, is refused — and the current link stays.
 */
import { col, defineTable, rel } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const posts = defineTable("viaone_posts", {
    columns: { id: col.integer().primaryKey(), title: col.text(), person_id: col.integer() },
    relations: {
        profile: rel.via(() => profiles, {
            steps: [{ table: "viaone_profiles", on: { from: "person_id", to: "person_id" } }],
            cardinality: "one"
        })
    },
    rls: "admin-only"
});
const profiles = defineTable("viaone_profiles", {
    columns: { id: col.integer().primaryKey(), bio: col.text(), person_id: col.integer(), deleted_at: col.timestamp({ withTimezone: true }) },
    softDelete: { field: "deleted_at" },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => { stand = await pgliteStand([posts, profiles], ""); }, 300_000);
afterAll(async () => { await stand?.close(); });
beforeEach(async () => {
    await stand.db.exec(`
        TRUNCATE viaone_posts, viaone_profiles;
        INSERT INTO viaone_posts (id, title, person_id) VALUES (1, 't', 1);
        INSERT INTO viaone_profiles (id, bio, person_id, deleted_at) VALUES (1, 'current', 1, NULL), (2, 'trashed', 2, now()), (3, 'free', NULL, NULL);
    `);
});

const links = async () => (await stand.rows("SELECT person_id FROM viaone_profiles ORDER BY id")).map(row => row.person_id);

describe("a to-one via link", () => {
    it.each([["missing", 999], ["trashed", 2]])("to a %s row is a 404 that changes nothing", async (_label, profile) => {
        const { status, body } = await stand.rest(ADMIN, "viaone_posts/1", "PATCH", { profile, title: "new" });
        expect(status).toBe(404);
        expect(body.error?.code).toBe("NOT_FOUND");
        expect(await links()).toEqual([1, 2, null]);
        expect(await stand.rows("SELECT title FROM viaone_posts")).toEqual([{ title: "t" }]);
    });

    it("to a row that is there moves the link", async () => {
        const { status } = await stand.rest(ADMIN, "viaone_posts/1", "PATCH", { profile: 3 });
        expect(status).toBe(200);
        expect(await links()).toEqual([null, 2, 1]);
    });

    it("to the row already linked keeps it", async () => {
        const { status } = await stand.rest(ADMIN, "viaone_posts/1", "PATCH", { profile: 1 });
        expect(status).toBe(200);
        expect(await links()).toEqual([1, 2, null]);
    });
});
