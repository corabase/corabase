/**
 * What is open under a row looks again when that row changes.
 *
 * `projects/1/notes` shows nothing to somebody who may not read project 1, but
 * was asked again only when a note was written: a project taken away from a
 * person, deleted, or handed to another parent left its notes on the screen.
 * Only what is under that very row is asked, and only a changed answer is sent.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { CORABASE_USER_ROLE } from "../src/security/rls-enforcement";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";
import { testUser } from "./helpers/spg-b-fixtures";

const OPEN = [{ operation: "all", using: "true" }] as const;
const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: [...OPEN] });
const replies = defineTable("replies", { columns: { id: col.integer().primaryKey(), noteId: col.integer() }, rls: [...OPEN] });
const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey(), projectId: col.integer() },
    relations: { replies: rel.hasMany((): AnyTableDef => replies, { foreignKey: "note_id" }) },
    rls: [...OPEN]
});
const projects = defineTable("projects", {
    columns: { id: col.integer().primaryKey(), owner: col.text(), title: col.text() },
    relations: { notes: rel.hasMany((): AnyTableDef => notes, { foreignKey: "project_id" }), tags: rel.manyToMany((): AnyTableDef => tags) },
    rls: [{ operation: "all", using: "true" }, { operation: "select", mode: "restrictive", using: "owner = cora.uid()" }]
});

const OTHERS = 200;
const ann = testUser({ uid: "ann", roles: ["user"] });

let s: PgliteStand;
let ws: FakeRealtimeSocket;
/** The paths read since the last `told()`. */
let read: string[];

const subscribe = (path: string, id?: string) => s.realtime.handleClientMessage("c", {
    type: id === undefined ? "subscribe_collection" : "subscribe_one",
    payload: { path, subscriptionId: id === undefined ? path : `${path}/${id}`, ...(id === undefined ? { orderBy: [["id", "asc"]] } : { id }) }
}, { uid: "ann", roles: ["user"] });

/** What the socket was sent since the last call: each subscription and the ids it shows. */
async function told(): Promise<Record<string, unknown>> {
    await new Promise((resolve) => setTimeout(resolve, 900));
    const said: Record<string, unknown> = {};
    for (const [text] of ws.send.mock.calls) {
        const frame: { subscriptionId: string; rows?: { id: number }[]; row?: { id: number } | null } = JSON.parse(text);
        said[frame.subscriptionId] = frame.rows ? frame.rows.map((row) => row.id) : frame.row?.id ?? null;
    }
    ws.send.mockClear();
    return said;
}
/** A change made outside the API, as change capture reports it. */
async function captured(table: string, op: "UPDATE" | "DELETE" | "TRUNCATE", id: number, statement: string) {
    await s.db.exec(statement);
    await s.realtime["handleCdcEvent"]({ schema: "public", table, op, row: op === "TRUNCATE" ? {} : { id } });
}

beforeEach(async () => {
    s = await pgliteStand([projects, notes, replies, tags], `
        INSERT INTO projects SELECT i, 'ann', 't' FROM generate_series(1, ${OTHERS + 1}) i;
        INSERT INTO notes SELECT i, i FROM generate_series(1, ${OTHERS + 1}) i;
        INSERT INTO replies SELECT i, i FROM generate_series(1, ${OTHERS + 1}) i;
        INSERT INTO tags VALUES (1); INSERT INTO projects_tags (project_id, tag_id) VALUES (1, 1);`, { policies: true });
    s.realtime.rlsUserRole = CORABASE_USER_ROLE;
    s.realtime["cdcTableMap"] = s.realtime["buildCdcTableMap"]();
    ws = fakeRealtimeSocket();
    s.realtime.addClient("c", ws);
    read = [];
    const collection = s.realtime["fetchCollectionWithAuth"].bind(s.realtime);
    s.realtime["fetchCollectionWithAuth"] = (...args) => { read.push(args[0]); return collection(...args); };
    const frame = s.realtime["fetchEntityFrame"].bind(s.realtime);
    s.realtime["fetchEntityFrame"] = (...args) => { read.push(args[0]); return frame(...args); };
}, 60_000);
afterEach(async () => {
    jest.restoreAllMocks();
    await s.close();
});

describe("what is open under project 1", () => {
    // `01` is the same key: the change reports it as the database spells it.
    const UNDER = ["projects/1/notes", "projects/01/tags", "projects/1/notes/1/replies"];
    const SHOWN = { "projects/1/notes": [1], "projects/01/tags": [1], "projects/1/notes/1/replies": [1], "projects/1/notes/1": 1 };
    const GONE = { "projects/1/notes": [], "projects/01/tags": [], "projects/1/notes/1/replies": [], "projects/1/notes/1": null };

    beforeEach(async () => {
        for (const path of UNDER) await subscribe(path);
        await subscribe("projects/1/notes", "1");
        expect(await told()).toEqual(SHOWN);
        read = [];
    }, 60_000);

    it("goes when the project is no longer the reader's, and comes back with it", async () => {
        await captured("projects", "UPDATE", 1, "UPDATE projects SET owner = 'bob' WHERE id = 1");
        expect(await told()).toEqual(GONE);
        await captured("projects", "UPDATE", 1, "UPDATE projects SET owner = 'ann' WHERE id = 1");
        expect(await told()).toEqual(SHOWN);
    }, 60_000);

    it("goes when the project is deleted, or all of them at once", async () => {
        await captured("projects", "DELETE", 1, "DELETE FROM projects_tags; DELETE FROM projects WHERE id = 1");
        expect(await told()).toEqual(GONE);
        await captured("projects", "UPDATE", 1, "INSERT INTO projects VALUES (1, 'ann', 't')");
        expect(await told()).toEqual({ ...SHOWN, "projects/01/tags": undefined });
        await captured("projects", "TRUNCATE", 0, "TRUNCATE projects CASCADE");
        expect(await told()).toEqual({ ...GONE, "projects/01/tags": undefined });
    }, 60_000);

    it("goes, two levels down, when the note in the middle moves to another project", async () => {
        await captured("notes", "UPDATE", 1, "UPDATE notes SET project_id = 2 WHERE id = 1");
        expect(await told()).toEqual({ "projects/1/notes": [], "projects/1/notes/1/replies": [], "projects/1/notes/1": null });
    }, 60_000);

    it("is sent nothing for an edit that changes none of it", async () => {
        expect((await s.rest(ann, "projects/1", "PATCH", { title: "new" })).status).toBe(200);
        expect(await told()).toEqual({});
        expect([...read].sort()).toEqual([...UNDER, "projects/1/notes"].sort());
    }, 60_000);
});

it(`one edited project reads nothing of what is open under ${OTHERS} others`, async () => {
    for (let i = 2; i <= OTHERS + 1; i++) await subscribe(i % 2 ? `projects/${i}/notes` : `projects/${i}/notes/${i}/replies`);
    await subscribe("projects/1/notes");
    await told();
    read = [];
    expect((await s.rest(ann, "projects/1", "PATCH", { title: "new" })).status).toBe(200);
    expect(await told()).toEqual({});
    expect(read).toEqual(["projects/1/notes"]);
}, 60_000);

it("forgets a path nobody has open", async () => {
    await subscribe("projects/1/notes/1/replies");
    expect(s.realtime["groupsUnderRow"].size).toBe(2);
    await s.realtime.removeClient("c");
    expect(s.realtime["groupsUnderRow"].size).toBe(0);
}, 60_000);
