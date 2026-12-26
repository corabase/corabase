/**
 * What a write through a relation answers about rows the caller cannot see.
 *
 * - A link's own columns, edited through a relation the caller may write and
 *   not read, answered 200 for a linked row and 404 for one that was not: the
 *   link list they may not read, one id at a time.
 * - A to-many `via` that joins on a column of the target took a target the
 *   caller cannot see, and read that column off it, where the to-one `via` and
 *   the `hasMany` answer that there is no such row.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const teams: AnyTableDef = defineTable("teams", {
    columns: { id: col.integer().primaryKey(), code: col.text(), name: col.text() },
    relations: {
        members: rel.manyToMany(() => people, {
            through: "team_members", sourceKey: "team_id", targetKey: "person_id",
            pivot: { role: col.text() }, access: { read: ["hr"] }
        }),
        badges: rel.via(() => people, {
            cardinality: "many",
            steps: [
                { table: "team_badges", on: { from: "id", to: "team_id" } },
                { table: "people", on: { from: "badge", to: "badge" } }
            ]
        })
    },
    rls: "admin-only"
});
const people: AnyTableDef = defineTable("people", {
    columns: { id: col.integer().primaryKey(), owner: col.text(), badge: col.text().unique(), deleted_at: col.timestamp({ withTimezone: true }) },
    softDelete: { field: "deleted_at" },
    hooks: { beforeQuery: ({ context }) => context.user?.roles?.includes("user") ? { filter: { owner: ["==", context.user.uid] } } : undefined },
    rls: "admin-only"
});
const teamBadges: AnyTableDef = defineTable("team_badges", {
    columns: { team_id: col.integer().primaryKey(), badge: col.text().primaryKey() },
    rls: "admin-only"
});

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([teams, people, teamBadges], `
        INSERT INTO teams VALUES (1, 'x', 'one');
        INSERT INTO people VALUES (1, 'plain', 'B1', NULL), (2, 'other', 'B2', NULL), (3, 'other', NULL, NULL), (4, 'plain', 'B4', now()), (5, 'plain', 'B5', NULL);
        INSERT INTO team_members (team_id, person_id, role) VALUES (1, 1, 'lead');
        INSERT INTO team_badges VALUES (1, 'B1'), (1, 'B2');
    `);
});
afterEach(() => s.close());

describe("a link edited through a relation the caller may not read", () => {
    // Through the driver: the route answers 204 with no body, which `rest` cannot read.
    const edit = async (id: number, user = PLAIN) => (await s.driver.withAuth(user))
        .updateRelationPivot({ path: "teams/1/members", targetId: id, pivot: { role: "x" } })
        .then(() => "edited", (error: unknown) => String(error));

    it("answers the same whether the row is linked or not", async () => {
        const [linked, unlinked] = [await edit(1), await edit(5)];
        expect(unlinked).toBe(linked);
        expect(await s.rest(PLAIN, "teams/1/members/1", "PATCH", { _pivot: { role: "x" } }))
            .toMatchObject({ status: 400, body: { error: { code: "FIELD_NOT_READABLE" } } });
        expect(await s.rows("SELECT role FROM team_members")).toEqual([{ role: "lead" }]);
    });

    it("is not told apart by unlinking it either", async () => {
        const [linked, unlinked] = [await s.rest(PLAIN, "teams/1/members/1", "DELETE"), await s.rest(PLAIN, "teams/1/members/5", "DELETE")];
        expect(linked.status).toBe(400);
        expect(unlinked).toEqual(linked);
    });

    it("is edited by a caller who may", async () => {
        expect(await edit(1, ADMIN)).toBe("edited");
        await s.driver.updateRelationPivot({ path: "teams/1/members", targetId: 1, pivot: { role: "server" } });
        expect(await s.rows("SELECT role FROM team_members")).toEqual([{ role: "server" }]);
    });
});

describe("a to-many via set to a target the caller cannot see", () => {
    const set = (id: number, user = PLAIN) => s.rest(user, "teams/1", "PATCH", { badges: [1, id] });
    const badges = () => s.rows("SELECT badge FROM team_badges ORDER BY badge");

    it.each([2, 3, 4])("answers person %i as a person who is not there", async id => {
        const [hidden, missing] = [await set(id), await set(99)];
        expect(missing.status).toBe(404);
        expect(JSON.stringify(hidden).replaceAll(`'${id}'`, "'99'")).toBe(JSON.stringify(missing));
        expect(await badges()).toEqual([{ badge: "B1" }, { badge: "B2" }]);
    });

    it("links one they can, and keeps the link they were never shown", async () => {
        expect((await set(5)).status).toBe(200);
        expect(await badges()).toEqual([{ badge: "B1" }, { badge: "B2" }, { badge: "B5" }]);
    });

    it("is open to a caller nothing is hidden from", async () => {
        expect((await set(2, ADMIN)).status).toBe(200);
    });
});
