/**
 * The history a caller is served is the history of the row they may read now,
 * not of every row the key ever named.
 *
 * Entries are kept by table and key, and a key can be used again: Ann's
 * "salary" is deleted for good, Bob creates his own, and his right to read it
 * was taken for a right to read hers, values and all. What a row-bound caller
 * gets begins where the row's life does; whoever the rules let read every row
 * of the table (an admin under the baseline, the service key) keeps all of it.
 *
 * The real routes, driver, policies and history table, over PGlite.
 */
import { afterEach, beforeAll, afterAll, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import { col, defineTable, type SecurityRule, type User } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createHistoryRoutes, type HonoEnv } from "@corabase/server";
import { markServiceKeyCaller } from "../../server/src/auth/rls-scope";

import { HistoryService, PRUNE_BATCH_SIZE } from "../src/history/HistoryService";
import { policyStampSql } from "../src/schema/ensure-policies";
import { planTablePolicies } from "../src/schema/generate-postgres-ddl-logic";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const own: [SecurityRule] = [{ operation: "all", ownerField: "owner" }];
const text = { slug: col.text().primaryKey(), owner: col.text(), body: col.text() };
const notes = defineTable("notes", { columns: text, history: true, rls: own });
const bins = defineTable("bins", {
    columns: { ...text, deletedAt: col.timestamp({ withTimezone: true }) },
    history: true, softDelete: true, rls: own
});
/** Bins whose readers are shown another `deletedAt` than the row's: none ever, and one always. */
const [cleared, stamped] = ([["cleared", null], ["stamped", "2026-01-01T00:00:00.000Z"]] as const).map(([name, deletedAt]) => defineTable(name, {
    columns: { ...text, deletedAt: col.timestamp({ withTimezone: true }) },
    history: true, softDelete: true, rls: own,
    hooks: { afterRead: ({ values }) => ({ ...values, deletedAt }) }
}));
/** No admin baseline: an admin reads what they own, like anybody. */
const diaries = defineTable("diaries", { columns: text, history: true, rls: own, defaultPolicies: false });
/** An admin is under the tenant rule too. */
const papers = defineTable("papers", {
    columns: { slug: col.text().primaryKey(), org: col.text().notNull(), body: col.text() },
    history: true,
    tenant: { field: "org", from: { claim: "org_id" }, bypassRoles: ["root"] },
    rls: [{ operation: "all", access: "authenticated" }]
});
const pairs = defineTable("pairs", {
    columns: { a: col.text().primaryKey(), b: col.integer().primaryKey(), owner: col.text(), body: col.text() },
    history: true, rls: own
});
const numbers = defineTable("numbers", {
    columns: { n: col.integer().primaryKey(), owner: col.text(), body: col.text() },
    history: true, rls: own
});
/** A read hook narrows everybody, so an admin reads some rows only. */
const scoped = defineTable("scoped", {
    columns: text, history: true, rls: own,
    hooks: { beforeQuery: () => undefined }
});
/** Three like `notes`, each of whose policies in the database a test changes by hand. */
const [added, altered, dropped] = ["added", "altered", "dropped"].map(name => defineTable(name, { columns: text, history: true, rls: own }));

const DEFS = [notes, bins, cleared, stamped, diaries, papers, pairs, numbers, scoped, added, altered, dropped];
const DESCRIPTORS = compileSchema(DEFS).map(table => table.descriptor);

const ANN = testUser({ uid: "ann", roles: ["user"] });
const BOB = testUser({ uid: "bob", roles: ["user"] });
const ROOT = testUser({ uid: "root", roles: ["admin"] });
const SERVICE = testUser({ uid: "service", roles: ["admin"] });
const inOrg = (user: User, org: string): User => ({ ...user, claims: { org_id: org } });

let s: PgliteStand;
let history: HistoryService;
beforeAll(async () => {
    // The stand has one request role: the admin baseline is written for it too.
    process.env.CORABASE_RLS_ADMIN_POLICIES = "public";
    s = await pgliteStand(DEFS, "", { policies: true });
    // As a boot, a push and a migrate leave the policies they wrote.
    for (const plan of planTablePolicies(compileSchema(DEFS))) await s.db.exec(policyStampSql(plan) ?? "");
    const service = s.driver.historyService;
    if (!service) throw new Error("the stand has no history service");
    history = service;
});
afterAll(async () => {
    delete process.env.CORABASE_RLS_ADMIN_POLICIES;
    await s.close();
});
afterEach(async () => {
    await s.db.exec(`TRUNCATE cora.entity_history, ${DEFS.map(def => compileSchema([def])[0].descriptor.table).join(", ")}`);
});

interface Entry { id: string; action: string; values: Record<string, unknown> }
interface Answer { status: number; data: Entry[]; total?: number; error?: { code: string; message: string } }

/** One request to the history routes. `scopes` as an API key narrowed to them carries. */
async function ask(user: User, path: string, method = "GET", scopes?: string[]): Promise<Answer> {
    const app = new Hono<HonoEnv>();
    app.use("/*", async (c, next) => {
        c.set("user", user);
        // As the auth middleware notes the request that presented the key.
        if (user === SERVICE) markServiceKeyCaller(c);
        c.set("driver", await s.driver.withAuth(user));
        if (scopes) c.set("scopes", scopes);
        await next();
    });
    app.route("/", createHistoryRoutes({ historyService: history, tables: () => ({ descriptors: DESCRIPTORS }), driver: s.driver }));
    const response = await app.request(`/${path}`, { method });
    const body = await response.json() as { data?: unknown; meta?: { total?: number }; error?: Answer["error"] };
    return { status: response.status, data: Array.isArray(body.data) ? body.data : [], total: body.meta?.total, error: body.error };
}
const seen = async (user: User, path: string) => {
    const answer = await ask(user, `${path}/history`);
    expect(answer.status).toBe(200);
    return answer.data.map(e => `${e.action} ${String(e.values.body)}`);
};

const create = async (user: User, path: string, values: Record<string, unknown>) =>
    (await s.driver.withAuth(user)).save({ path, values, status: "new" });
const edit = async (user: User, path: string, id: string, values: Record<string, unknown>) =>
    (await s.driver.withAuth(user)).save({ path, id, values, status: "existing" });
const remove = async (user: User, path: string, id: string, hard = false) =>
    (await s.driver.withAuth(user)).delete({ row: { id, path }, hard });

/** Ann's row lives, changes and is deleted for good. */
async function annsLife(table: string, end: "api" | "sql" = "api") {
    await create(ANN, table, { slug: "salary", owner: "ann", body: "ann 100" });
    await edit(ANN, table, "salary", { body: "ann 200" });
    if (end === "api") await remove(ANN, table, "salary", true);
    else await s.db.exec(`DELETE FROM ${table} WHERE slug = 'salary'`);
}

describe("a key used again after a hard delete", () => {
    it("shows the new row's owner the new row's entries only, and counts those", async () => {
        await annsLife("notes");
        await create(BOB, "notes", { slug: "salary", owner: "bob", body: "bob 1" });
        await edit(BOB, "notes", "salary", { body: "bob 2" });
        const answer = await ask(BOB, "notes/salary/history");
        expect(answer.data.map(e => e.values.body)).toEqual(["bob 2", "bob 1"]);
        expect(answer.total).toBe(2);
        expect(JSON.stringify(answer)).not.toContain("ann");
    });

    it("pages within the life", async () => {
        await annsLife("notes");
        await create(BOB, "notes", { slug: "salary", owner: "bob", body: "bob 1" });
        await edit(BOB, "notes", "salary", { body: "bob 2" });
        expect((await ask(BOB, "notes/salary/history?limit=1&offset=1")).data.map(e => e.values.body)).toEqual(["bob 1"]);
        expect((await ask(BOB, "notes/salary/history?limit=1&offset=2")).data).toEqual([]);
    });

    it("refuses a revert to an entry of the earlier row as one that does not exist", async () => {
        await annsLife("notes");
        await create(BOB, "notes", { slug: "salary", owner: "bob", body: "bob 1" });
        const [first] = await s.rows("SELECT id FROM cora.entity_history ORDER BY updated_at LIMIT 1");
        const refused = await ask(BOB, `notes/salary/history/${first.id}/revert`, "POST");
        const missing = await ask(BOB, "notes/salary/history/nope/revert", "POST");
        expect(refused.status).toBe(404);
        expect({ ...refused.error, message: refused.error?.message.replace(String(first.id), "nope") }).toEqual(missing.error);
        expect(await s.rows("SELECT body FROM notes")).toEqual([{ body: "bob 1" }]);
    });

    it("still reverts within the life", async () => {
        await annsLife("notes");
        await create(BOB, "notes", { slug: "salary", owner: "bob", body: "bob 1" });
        await edit(BOB, "notes", "salary", { body: "bob 2" });
        const { data } = await ask(BOB, "notes/salary/history");
        expect((await ask(BOB, `notes/salary/history/${data[1].id}/revert`, "POST")).status).toBe(200);
        expect(await s.rows("SELECT body FROM notes")).toEqual([{ body: "bob 1" }]);
    });

    it("tells a composite key's rows apart", async () => {
        await create(ANN, "pairs", { a: "x", b: 1, owner: "ann", body: "ann 1" });
        await remove(ANN, "pairs", "x:::1");
        await create(BOB, "pairs", { a: "x", b: 2, owner: "bob", body: "bob other" });
        await create(BOB, "pairs", { a: "x", b: 1, owner: "bob", body: "bob 1" });
        expect(await seen(BOB, "pairs/x:::1")).toEqual(["create bob 1"]);
    });

    it("finds the row's entries under another spelling of its key", async () => {
        await create(ANN, "numbers", { n: 10, owner: "ann", body: "ann 1" });
        await remove(ANN, "numbers", "10");
        await create(BOB, "numbers", { n: 10, owner: "bob", body: "bob 1" });
        expect(await seen(BOB, "numbers/010")).toEqual(["create bob 1"]);
    });
});

describe("a life whose end or beginning was not recorded", () => {
    it("ends at the next create when the row was deleted by SQL", async () => {
        await annsLife("notes", "sql");
        await create(BOB, "notes", { slug: "salary", owner: "bob", body: "bob 1" });
        expect(await seen(BOB, "notes/salary")).toEqual(["create bob 1"]);
    });

    it("keeps the entries after the delete of a row made by SQL", async () => {
        await annsLife("notes");
        await s.db.exec("INSERT INTO notes VALUES ('salary', 'bob', 'bob 1')");
        expect(await seen(BOB, "notes/salary")).toEqual([]);
        await edit(BOB, "notes", "salary", { body: "bob 2" });
        expect(await seen(BOB, "notes/salary")).toEqual(["update bob 2"]);
    });

    it("keeps every entry of a row whose create was never recorded", async () => {
        await s.db.exec("INSERT INTO notes VALUES ('old', 'bob', 'bob 1')");
        await edit(BOB, "notes", "old", { body: "bob 2" });
        await edit(BOB, "notes", "old", { body: "bob 3" });
        expect(await seen(BOB, "notes/old")).toEqual(["update bob 3", "update bob 2"]);
    });
});

describe("a table with a trash", () => {
    const bobsBin = async () => {
        await create(BOB, "bins", { slug: "k", owner: "bob", body: "bob 1" });
        await edit(BOB, "bins", "k", { body: "bob 2" });
        await remove(BOB, "bins", "k");
    };

    it("keeps the row's history while it is in the trash", async () => {
        await bobsBin();
        expect(await seen(BOB, "bins/k")).toEqual(["delete bob 2", "update bob 2", "create bob 1"]);
    });

    it("keeps it through a restore, a second delete and a second restore", async () => {
        await bobsBin();
        await edit(BOB, "bins", "k", { deletedAt: null });
        await remove(BOB, "bins", "k");
        await edit(BOB, "bins", "k", { deletedAt: null });
        await edit(BOB, "bins", "k", { body: "bob 3" });
        expect(await seen(BOB, "bins/k")).toEqual([
            "update bob 3", "update bob 2", "delete bob 2", "update bob 2", "delete bob 2", "update bob 2", "create bob 1"
        ]);
    });

    it("ends at a purge of the trashed row", async () => {
        await create(ANN, "bins", { slug: "k", owner: "ann", body: "ann 1" });
        await remove(ANN, "bins", "k");
        await remove(ANN, "bins", "k", true);
        await create(BOB, "bins", { slug: "k", owner: "bob", body: "bob 1" });
        expect(await seen(BOB, "bins/k")).toEqual(["create bob 1"]);
    });

    it.each([["purged from the trash", true], ["deleted for good while live", false]])(
        "ends at the hard delete of a row %s, when the next one is made by SQL", async (_name, trashedFirst) => {
            await create(ANN, "bins", { slug: "k", owner: "ann", body: "ann 1" });
            if (trashedFirst) await remove(ANN, "bins", "k");
            await remove(ANN, "bins", "k", true);
            await s.db.exec("INSERT INTO bins VALUES ('k', 'bob', 'bob 1', NULL)");
            expect(await seen(BOB, "bins/k")).toEqual([]);
            await edit(BOB, "bins", "k", { body: "bob 2" });
            await remove(BOB, "bins", "k");
            expect(await seen(BOB, "bins/k")).toEqual(["delete bob 2", "update bob 2"]);
        }
    );
});

describe("a trash the readers are shown another way", () => {
    it("keeps the history of a row in it that is shown as live", async () => {
        await create(ANN, "cleared", { slug: "k", owner: "ann", body: "ann 1" });
        await edit(ANN, "cleared", "k", { body: "ann 2" });
        await remove(ANN, "cleared", "k");
        expect(await seen(ANN, "cleared/k")).toEqual(["delete ann 2", "update ann 2", "create ann 1"]);
    });

    it("does not take a live row shown as deleted for the one deleted before it", async () => {
        await create(ANN, "stamped", { slug: "k", owner: "ann", body: "ann 1" });
        await remove(ANN, "stamped", "k", true);
        await s.db.exec("INSERT INTO stamped VALUES ('k', 'bob', 'bob 1', NULL)");
        expect(await seen(BOB, "stamped/k")).toEqual([]);
    });
});

describe("who is served every life", () => {
    const twoLives = async (table: string) => {
        await annsLife(table);
        await create(BOB, table, { slug: "salary", owner: "bob", body: "bob 1" });
    };
    const whole = ["create bob 1", "delete ann 200", "update ann 200", "create ann 100"];

    it("the service key, and an admin the rules let read every row", async () => {
        await twoLives("notes");
        expect(await seen(SERVICE, "notes/salary")).toEqual(whole);
        expect(await seen(ROOT, "notes/salary")).toEqual(whole);
    });

    it("may put the earlier row's version back", async () => {
        await twoLives("notes");
        const { data } = await ask(ROOT, "notes/salary/history");
        expect((await ask(ROOT, `notes/salary/history/${data[3].id}/revert`, "POST")).status).toBe(200);
    });

    it("not an admin the rules hold to their own rows", async () => {
        await annsLife("diaries");
        await create(ROOT, "diaries", { slug: "salary", owner: "root", body: "root 1" });
        expect(await seen(ROOT, "diaries/salary")).toEqual(["create root 1"]);
    });

    it("not an admin whose reads a hook may narrow", async () => {
        await annsLife("scoped");
        await create(ROOT, "scoped", { slug: "salary", owner: "root", body: "root 1" });
        expect(await seen(ROOT, "scoped/salary")).toEqual(["create root 1"]);
    });

    it.each([
        ["added", "CREATE POLICY by_hand ON added AS RESTRICTIVE FOR SELECT USING (owner = cora.uid())"],
        ["altered", "ALTER POLICY altered_default_admin_read ON altered USING (owner = cora.uid())"],
        ["dropped", "DROP POLICY dropped_default_admin_read ON dropped"]
    ])("not an admin held to some rows by a policy %s in the database", async (table, change) => {
        await twoLives(table);
        expect(await seen(ROOT, `${table}/salary`)).toEqual(whole);
        await remove(BOB, table, "salary");
        await s.db.exec(change);
        await create(ROOT, table, { slug: "salary", owner: "root", body: "root 1" });
        expect(await seen(ROOT, `${table}/salary`)).toEqual(["create root 1"]);
    });

    it("not an admin of another tenant", async () => {
        const [ann, root] = [inOrg(ANN, "one"), inOrg(ROOT, "two")];
        await create(ann, "papers", { slug: "plan", body: "one's plan" });
        await remove(ann, "papers", "plan");
        await create(root, "papers", { slug: "plan", body: "two's plan" });
        expect(await seen(root, "papers/plan")).toEqual(["create two's plan"]);
    });

    it("not a caller who only shares the service's name, nor a key narrowed below it", async () => {
        await annsLife("diaries");
        const named = testUser({ uid: "service", roles: ["user"] });
        await create(named, "diaries", { slug: "salary", owner: "service", body: "mine" });
        expect(await seen(named, "diaries/salary")).toEqual(["create mine"]);
        // An administrator of that name did not present the key either.
        expect(await seen({ ...SERVICE }, "diaries/salary")).toEqual(["create mine"]);
        expect((await seen(SERVICE, "diaries/salary")).length).toBeGreaterThan(1);
        const narrowed = await ask(SERVICE, "diaries/salary/history", "GET", ["data:read"]);
        expect(narrowed.data.map(e => e.action)).toEqual(["create"]);
    });
});

describe("where a life begins, entry by entry", () => {
    const LIVE = { inTrash: false };
    const BIN = { softDeleteField: "deletedAt", inTrash: false };
    /** Record entries as older versions left them, each `[action, minute, body, more]`. */
    async function entries(list: [string, number, string, Record<string, unknown>?][], previous?: Record<string, unknown>[]) {
        for (const [i, [action, minute, body, more]] of list.entries()) {
            await s.db.query(
                `INSERT INTO cora.entity_history (id, table_name, entity_id, action, changed_fields, "values", previous_values, updated_at, format)
                 VALUES ($1, 'notes', 'k', $2, $3, $4, $5, timestamptz '2026-12-01' + make_interval(mins => $6), 1)`,
                [`${9 - i}`, action, action === "update" ? ["body"] : null, JSON.stringify({ body, ...more }), previous?.[i] ? JSON.stringify(previous[i]) : null, minute]
            );
        }
    }
    const life = async (row: { softDeleteField?: string; inTrash: boolean }) => {
        const { data, total } = await history.fetchHistory("notes", "k", { limit: 50, life: row });
        expect(total).toBe(data.length);
        return data.map(e => e.values?.body);
    };

    it("two creates and no delete between them: the later one, whichever upsert won", async () => {
        await entries([["create", 1, "a"], ["update", 2, "b"], ["create", 3, "c"], ["update", 4, "d"]]);
        expect(await life(LIVE)).toEqual(["d", "c"]);
    });

    it("entries of one instant: a delete among them ends what it cannot be told from", async () => {
        await entries([["create", 1, "a"], ["delete", 1, "b"]]);
        expect(await life(LIVE)).toEqual([]);
    });

    it("entries of one instant: a create and its update stay together", async () => {
        await entries([["create", 1, "a"], ["update", 1, "b"]]);
        expect((await life(LIVE)).sort()).toEqual(["a", "b"]);
    });

    it("nothing recorded as an end: every entry", async () => {
        await entries([["update", 1, "a"], ["update", 2, "b"]]);
        expect(await life(LIVE)).toEqual(["b", "a"]);
    });

    it("whole previous rows and view-model dates of old entries say a row was in the trash", async () => {
        const at = { deletedAt: { __type: "date", value: "2026-12-01T00:01:00.000Z" } };
        await entries(
            [["create", 1, "a"], ["delete", 2, "a"], ["update", 3, "a", { deletedAt: null }], ["delete", 4, "a"], ["delete", 5, "a", at]],
            [{}, {}, { body: "a", ...at }]
        );
        expect(await life(BIN)).toEqual([]);
        await s.db.exec("DELETE FROM cora.entity_history WHERE id = '5'");
        expect(await life({ ...BIN, inTrash: true })).toEqual(["a", "a", "a", "a"]);
        expect(await life(BIN)).toEqual([]);
    });

    it("a sweep takes the oldest entries first: an end never goes before what it ends", async () => {
        const record = (id: string, action: string, days: string) => `INSERT INTO cora.entity_history (id, table_name, entity_id, action, updated_at)
            SELECT ${id}, 'notes', 'k', '${action}', now() - interval '1 year' + ${days} FROM generate_series(1, ${action === "update" ? PRUNE_BATCH_SIZE - 1 : 1}) AS n;`;
        // Stored in this order, which is the order an unordered batch reads.
        await s.db.exec(record("'end'", "delete", "interval '1 day'") + record("'filler ' || n", "update", "interval '2 days'") + record("'begin'", "create", "interval '0'"));
        const one = new AbortController();
        const swept = history.pruneExpired({ signal: one.signal });
        one.abort();
        expect(await swept).toBe(PRUNE_BATCH_SIZE);
        expect(await s.rows("SELECT action FROM cora.entity_history")).toEqual([{ action: "update" }]);
    });
});
