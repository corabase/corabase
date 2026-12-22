/**
 * `cora storage orphans` reads every table of the database, not only the ones
 * that are served: a file named only in a many-to-many's pivot column was
 * reported as unused and deleted. A table it cannot read is named, and then
 * nothing is deleted.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineTable, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { deleteScannedOrphans, findOrphans, type ReferenceSources, type StoredObjectEntry } from "../../server/src/storage/maintenance";
import type { StorageController } from "../../server/src/storage/types";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;
const tracks = defineTable("tracks", { columns: { id: col.bigint({ mode: "number" }).primaryKey(), cover: col.text() }, rls: [...RLS] });
const albums = defineTable("albums", {
    columns: { id: col.integer().primaryKey(), info: col.jsonb() },
    relations: { tracks: rel.manyToMany(() => tracks, { through: "album_tracks", sourceKey: "album_id", targetKey: "track_id", pivot: { sleeve: col.text() } }) },
    history: true,
    rls: [...RLS]
});
const DEFS = [tracks, albums];

/** A value forty objects down. */
const deep = (value: string): string => `${'{"a":'.repeat(40)}"${value}"${"}".repeat(40)}`;

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand(DEFS, `
        INSERT INTO tracks SELECT 9007199254740992 + n, 'track-' || n || '.png' FROM generate_series(0, 40) n;
        INSERT INTO albums VALUES (1, '${deep("deep.png")}');
        INSERT INTO album_tracks (album_id, track_id, sleeve) VALUES (1, 9007199254740992, 'pics/pivot.png');
        CREATE TABLE imported (note text, files text[], raw bytea);
        INSERT INTO imported SELECT 'n' || n, ARRAY['keyless-' || n || '.png'], 'x' FROM generate_series(1, 30) n;
        CREATE SCHEMA other; CREATE TABLE other.settings (key text PRIMARY KEY, value json);
        INSERT INTO other.settings VALUES ('logo', '{"logo.png": "caption \\u0000"}');
        CREATE TABLE cora.staged_changes (id text PRIMARY KEY, proposed jsonb);
        INSERT INTO cora.staged_changes VALUES ('c1', '{"cover": "staged.png"}');
        CREATE TABLE cora.cron_logs (id text PRIMARY KEY, result jsonb);
        INSERT INTO cora.cron_logs VALUES ('l1', '{"failed": [{"key": "logged.png"}]}');
    `);
}, 60_000);
afterAll(async () => { await stand.close(); });

const LONG_AGO = "2020-01-01T00:00:00.000Z";

/** A source holding the given keys, every one years old, that notes what is deleted. */
function sourceHolding(keys: string[], deleted: string[] = []): StorageController {
    const unused = (): never => { throw new Error("a sweep neither writes nor reads a file"); };
    return {
        listObjects: async (prefix: string) => ({
            items: prefix !== "" ? [] : keys.map(fullPath => ({
                fullPath, name: fullPath, size: 1, updated: LONG_AGO, bucket: "test", root: null, parent: null, toString: () => fullPath
            })),
            prefixes: []
        }),
        statObject: async () => ({ size: 1, lastModified: Date.parse(LONG_AGO), contentType: "image/png", customMetadata: {} }),
        deleteObject: async (key: string) => { deleted.push(key); },
        putObject: unused, getSignedUrl: unused, getObject: unused,
        getType: () => "test"
    };
}

const sources = (): ReferenceSources => ({ tables: compileSchema(DEFS), driverFor: () => stand.driver });
const orphansAmong = async (keys: string[]) => {
    const { orphans, unscanned } = await findOrphans({ ...sources(), controller: sourceHolding(keys), olderThanMs: 1 });
    return { orphans: orphans.map(orphan => orphan.key), unscanned };
};

describe("storage orphans over the tables no collection serves", () => {
    it("keeps a file named in a pivot column, an undeclared table, a table with no key or one of Corabase's own", async () => {
        const named = ["pics/pivot.png", "keyless-1.png", "keyless-30.png", "logo.png", "staged.png", "deep.png"];
        expect(await orphansAmong([...named, "unused.png"])).toEqual({ orphans: ["unused.png"], unscanned: [] });
    });

    it("does not take a sweep's own record for a use of the file it failed to delete", async () => {
        expect((await orphansAmong(["logged.png"])).orphans).toEqual(["logged.png"]);
    });

    it("reads every row of a table whose keys JavaScript cannot tell apart, page by page", async () => {
        const covers: unknown[] = [];
        for await (const rows of stand.driver.scanStoredRows({ path: "tracks", pageSize: 3 })) covers.push(...rows.map(row => row.cover));
        expect(covers).toHaveLength(41);
        expect(new Set(covers).size).toBe(41);
    });

    it("hands over a table of many pages whole", async () => {
        const counted = new Map<string, number>();
        await stand.driver.scanOtherTables({
            except: ["tracks", "albums"], pageSize: 7,
            visit: async (table, rows) => { counted.set(table, (counted.get(table) ?? 0) + rows.length); }
        });
        expect(counted.get("public.imported")).toBe(30);
        expect(counted.has("public.tracks")).toBe(false);
    });

    it("deletes nothing when one of them cannot be read, and names it", async () => {
        const deleted: string[] = [];
        const candidates: StoredObjectEntry[] = [{ key: "unused.png", size: 1, updated: LONG_AGO }];
        const sweep = () => deleteScannedOrphans({ ...sources(), controller: sourceHolding([], deleted), candidates, olderThanMs: 1 });

        // A connection that is not the owner's, and that a policy filters.
        await stand.db.exec(`
            ALTER TABLE imported ENABLE ROW LEVEL SECURITY; ALTER TABLE tracks ENABLE ROW LEVEL SECURITY;
            CREATE ROLE deploy; GRANT USAGE ON SCHEMA public, other, cora TO deploy;
            GRANT SELECT ON ALL TABLES IN SCHEMA public, cora TO deploy; SET ROLE deploy;
        `);
        try {
            const { unscanned } = await sweep();
            expect(unscanned.map(entry => entry.collection).sort()).toEqual(["other.settings", "public.imported", "tracks"]);
            expect(unscanned.find(entry => entry.collection === "other.settings")?.reason).toContain("permission denied");
            expect(deleted).toEqual([]);
        } finally {
            await stand.db.exec("RESET ROLE; ALTER TABLE imported DISABLE ROW LEVEL SECURITY; ALTER TABLE tracks DISABLE ROW LEVEL SECURITY;");
        }
        expect((await sweep()).deleted).toEqual(["unused.png"]);
    });

    it("counts a database whose driver cannot read its other tables as unread", async () => {
        const { orphans, unscanned } = await findOrphans({
            tables: [], driverFor: () => undefined, controller: sourceHolding(["unused.png"]), olderThanMs: 1,
            databases: () => [["(default)", stand.driver], ["analytics", {
                fetchCollection: async () => [], fetchOne: async () => undefined, save: async () => ({}),
                delete: async () => undefined, checkUniqueField: async () => true
            }]]
        });
        expect(orphans.map(orphan => orphan.key)).toEqual(["unused.png"]);
        expect(unscanned.map(entry => entry.collection)).toEqual(["analytics: (other tables)"]);
    });
});
