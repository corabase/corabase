/**
 * What an open list shows once the database's tables were read again: a push,
 * a migration or a hand changed them under a running server.
 *
 * No row was written, so nothing asked the lists to look again. One that had
 * failed over a column that was gone stayed in error, one over a table that
 * had been withheld kept what it had, and after a stricter policy the rows it
 * took away stayed on the screen, each until the next write to the table.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";
import { RealtimeService } from "../src/services/realtimeService";
import { policyStand } from "./helpers/policy-stand";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";

const docs = defineTable("docs", {
    columns: { id: col.integer().primaryKey(), owner: col.text(), phone: col.text() },
    rls: [{ name: "published", operation: "select", access: "public" }]
});
const other = defineTable("other", { columns: { id: col.integer().primaryKey() }, rls: [{ operation: "select", access: "public" }] });
const tables = () => compileSchema([docs, other]);

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("an open list, once the tables were read again", () => {
    let db: PGlite;
    let realtime: RealtimeService;
    let ws: FakeRealtimeSocket;
    /** The database changed under the server, which heard of it. */
    let reread: () => Promise<unknown>;

    /** What each subscription was sent since the last call: its rows' ids, or the error's code. */
    const told = async () => {
        await pause(700);
        const said = ws.send.mock.calls.map(([text]) => {
            const frame = JSON.parse(text) as { subscriptionId: string; rows?: { id: number }[]; payload?: { error?: { code?: string } } };
            return `${frame.subscriptionId} ${frame.rows ? JSON.stringify(frame.rows.map((row) => row.id)) : frame.payload?.error?.code ?? "error"}`;
        }).sort();
        ws.send.mockClear();
        return said;
    };
    const reads = () => {
        const count = { read: 0 };
        const read = realtime["fetchCollectionWithAuth"].bind(realtime);
        realtime["fetchCollectionWithAuth"] = (...args) => { count.read++; return read(...args); };
        return count;
    };

    beforeEach(async () => {
        ({ db } = await policyStand([docs, other]));
        await db.exec("INSERT INTO docs VALUES (1, 'ann', 'p'), (2, 'bob', 'q')");
        const bootstrapper = createPostgresBootstrapper({ connection: pgliteNodePg(db) });
        const opened = await bootstrapper.initializeDriver({ tables: tables(), introspectCollections: false, provision: false, realtime: false });
        if (!(opened.realtimeProvider instanceof RealtimeService) || !opened.refreshTables) throw new Error("not the Postgres driver");
        realtime = opened.realtimeProvider;
        const refresh = opened.refreshTables;
        reread = () => refresh(tables(), { databaseChanged: true });
        ws = fakeRealtimeSocket();
        realtime.addClient("c", ws);
        for (const [subscriptionId, path] of [["docs", "docs"], ["other", "other"]]) {
            await realtime.handleClientMessage("c", { type: "subscribe_collection", payload: { path, subscriptionId, orderBy: [["id", "asc"]] } }, { uid: "u", roles: ["user"] });
        }
        expect(await told()).toEqual(["docs [1,2]", "other []"]);
    }, 120_000);
    afterEach(async () => {
        jest.restoreAllMocks();
        await realtime.destroy();
        await db.close();
    });

    it("comes back from the error a dropped column gave it", async () => {
        await db.exec("ALTER TABLE docs DROP COLUMN phone");
        await realtime.notifyUpdate("docs", "1", { id: 1 });
        const [failed, ...more] = await told();
        expect(failed).toMatch(/^docs (?!\[)/);
        expect(more).toEqual([]);

        await reread();
        expect(await told()).toEqual(["docs [1,2]"]);
    }, 60_000);

    it("comes back once the table is protected again", async () => {
        await db.exec("ALTER TABLE docs DISABLE ROW LEVEL SECURITY");
        await reread();
        expect(await told()).toEqual(["docs error"]);

        await db.exec("ALTER TABLE docs ENABLE ROW LEVEL SECURITY");
        await reread();
        expect(await told()).toEqual(["docs [1,2]"]);
    }, 60_000);

    it("drops the rows a stricter policy takes away", async () => {
        await db.exec("CREATE POLICY only_ann ON docs AS RESTRICTIVE FOR SELECT USING (owner = 'ann')");
        await reread();
        expect(await told()).toEqual(["docs [1]"]);
    }, 60_000);

    it("is not read again for a change that touches neither its table nor a policy", async () => {
        await reread();
        await told();
        const count = reads();
        await db.exec("CREATE INDEX ON docs (owner); CREATE TABLE somebody_elses (id integer)");
        await reread();
        expect(await told()).toEqual([]);
        expect(count.read).toBe(0);
    }, 60_000);
});
