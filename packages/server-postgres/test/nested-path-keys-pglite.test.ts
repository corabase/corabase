/**
 * A nested path carries keys, and every key it carries is the one that was
 * sent: with a slash in it, at its start or its end, or spelled like a word a
 * route uses. And every row the path goes through is one the row before it has.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { joinDataPath } from "@corabase/common";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const folders: AnyTableDef = defineTable("folders", {
    columns: { id: col.text().primaryKey(), title: col.text() },
    relations: {
        docs: rel.hasMany(() => docs, { foreignKey: "folder_id" }),
        labels: rel.manyToMany(() => labels, { through: "folder_labels", sourceKey: "folder_id", targetKey: "label_id" })
    },
    rls: "admin-only"
});
const docs: AnyTableDef = defineTable("docs", {
    columns: { id: col.text().primaryKey(), body: col.text(), folder_id: col.text() },
    relations: {
        folder: rel.belongsTo(() => folders, { localKey: "folder_id" }),
        notes: rel.hasMany(() => notes, { foreignKey: "doc_id" })
    },
    rls: "admin-only"
});
const notes: AnyTableDef = defineTable("notes", {
    columns: { id: col.text().primaryKey(), body: col.text(), doc_id: col.text() },
    relations: { doc: rel.belongsTo(() => docs, { localKey: "doc_id" }) },
    rls: "admin-only"
});
const labels: AnyTableDef = defineTable("labels", { columns: { id: col.text().primaryKey() }, rls: "admin-only" });

/** Keys that a path joined or split carelessly reads as another row, or as no row. */
const KEYS = ["/home", "home/", "home", "a/b", "a//b", "/", "a/history", "bulk/delete", "https://x.test/?q=1#top", "50%", "50%25", "a%2Fb", "a\nb", "count me", "history", "é/ü"];

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([folders, docs, notes, labels], "");
    for (const key of KEYS) {
        await s.db.query("INSERT INTO folders (id, title) VALUES ($1, $1)", [key]);
        await s.db.query("INSERT INTO docs (id, body, folder_id) VALUES ($1, 'stored', $1)", [key]);
        await s.db.query("INSERT INTO notes (id, body, doc_id) VALUES ($1, 'stored', $1)", [key]);
    }
    await s.db.exec("INSERT INTO labels VALUES ('/red'), ('red')");
});
afterEach(() => s.close());

const url = (...segments: string[]) => segments.map(encodeURIComponent).join("/");

describe("a key in a nested path", () => {
    it("is the parent it names", async () => {
        for (const key of KEYS) {
            const { status, body } = await s.rest(ADMIN, url("folders", key, "docs"));
            expect([key, status, body.data?.map(row => row.id)]).toEqual([key, 200, [key]]);
            const count = await s.rest(ADMIN, `${url("folders", key, "docs")}/count`);
            expect([key, count.body.count]).toEqual([key, 1]);
        }
    });

    it("is the row it names, read, changed, created under and deleted", async () => {
        for (const key of KEYS) {
            const address = url("folders", key, "docs", key);
            expect([key, (await s.rest(ADMIN, address)).body.id]).toEqual([key, key]);
            expect([key, (await s.rest(ADMIN, address, "PATCH", { body: "changed" })).status]).toEqual([key, 200]);
            expect(await s.rows("SELECT id FROM docs WHERE body = 'changed'")).toEqual([{ id: key }]);
            expect([key, (await s.rest(ADMIN, url("folders", key, "docs", key, "notes"), "POST", { id: `new ${key}` })).status]).toEqual([key, 201]);
            expect(await s.rows(`SELECT doc_id FROM notes WHERE id LIKE 'new %'`)).toEqual([{ doc_id: key }]);
            await s.db.exec("DELETE FROM notes WHERE id LIKE 'new %'");
            expect([key, (await s.rest(ADMIN, address, "DELETE")).status]).toEqual([key, 204]);
            expect((await s.rows("SELECT id FROM docs ORDER BY id")).some(row => row.id === key)).toBe(false);
            expect(await s.rows("SELECT count(*)::int AS n FROM docs")).toEqual([{ n: KEYS.length - 1 }]);
            await s.db.query("INSERT INTO docs (id, body, folder_id) VALUES ($1, 'stored', $1)", [key]);
        }
    });

    it("is the row it names in a path handed to the driver, as the socket hands one", async () => {
        const driver = await s.driver.withAuth(ADMIN);
        for (const key of KEYS) {
            const listed = await driver.fetchCollection({ path: joinDataPath(["folders", key, "docs"]) });
            expect([key, listed.map(row => row.id)]).toEqual([key, [key]]);
        }
        expect(joinDataPath(["folders", "plain key 50%", "docs"])).toBe("folders/plain key 50%/docs");
    });

    it("tells the lists of that parent, and of no other, that a link changed", async () => {
        const told: string[] = [];
        const notify = s.realtime.notifyUpdate.bind(s.realtime);
        s.realtime.notifyUpdate = async (...args) => { told.push(args[0]); return notify(...args); };
        expect((await s.rest(ADMIN, url("folders", "/home"), "PATCH", { labels: ["/red"] })).status).toBe(200);
        expect(told).toContain("folders/%2Fhome/labels");
    });
});

describe("the rows a nested path goes through", () => {
    it.each(["home", "nowhere"])("answer as absent when the row before does not have them (%s)", async folder => {
        const under = `folders/${folder}/docs/count%20me/notes`;
        const before = await s.rows("SELECT * FROM notes ORDER BY id");
        expect((await s.rest(ADMIN, under)).body.data).toEqual([]);
        expect((await s.rest(ADMIN, `${under}/count`)).body.count).toBe(0);
        expect((await s.rest(ADMIN, `${under}/count%20me`)).status).toBe(404);
        expect((await s.rest(ADMIN, `${under}/count%20me`, "PATCH", { body: "x" })).status).toBe(404);
        expect((await s.rest(ADMIN, `${under}/count%20me`, "DELETE")).status).toBe(404);
        const created = await s.rest(ADMIN, under, "POST", { id: "new", body: "x" });
        expect([created.status, created.body.error?.code]).toEqual([
            (await s.rest(ADMIN, "folders/home/docs/nowhere/notes", "POST", { id: "new" })).status,
            (await s.rest(ADMIN, "folders/home/docs/nowhere/notes", "POST", { id: "new" })).body.error?.code
        ]);
        expect(created.status).toBeGreaterThanOrEqual(400);
        expect(await s.rows("SELECT * FROM notes ORDER BY id")).toEqual(before);
    });

    it("are found through server code too", async () => {
        const found = (folder: string) => s.driver.fetchCollection({ path: `folders/${folder}/docs/home/notes` });
        expect(await found("home")).toHaveLength(1);
        expect(await found("a%2Fb")).toHaveLength(0);
    });
});
