/**
 * An app may keep its tenants apart with `beforeQuery` alone, as the example in
 * the docs does. So a row may not be written out of its writer's scope: not on
 * any way in, and not by a hook, a default or a trigger either. Up to 0.43.1
 * each was undone behind a 500; it is a 403 `WRITE_DENIED` now, and the first
 * change that turned the 500 into an answer let every one of them through.
 *
 * Two ways do write such a row, as they always have, and are pinned as they
 * are: a link edited from the other side, and `Prefer: return=minimal` on a
 * table whose `rls` lets the writer add rows and not read them.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";

let mockWssInstance: { on: jest.Mock } | null = null;

// Only the server is replaced, as in the other socket suites.
jest.mock("ws", () => ({
    ...jest.requireActual<typeof import("ws")>("ws"),
    WebSocketServer: jest.fn().mockImplementation(() => {
        const instance = { on: jest.fn(), clients: new Set() };
        mockWssInstance = instance;
        return instance;
    })
}));

import { compileSchema } from "@corabase/common";
import { MCP_TOOLS } from "../../server/src/mcp/mcp-tools";
import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { pgliteSocket, type PgliteSocket } from "./helpers/pglite-socket";

const signedIn = [{ operation: "all", access: "authenticated" }] as const;

const docs = defineTable("docs", {
    columns: {
        id: col.integer().primaryKey(),
        code: col.text().unique(),
        title: col.text(),
        tenant: col.text().default("b"),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    softDelete: { field: "deletedAt" },
    rls: [...signedIn],
    hooks: {
        beforeQuery: () => ({ filter: { tenant: ["==", "a"] } }),
        beforeSave: ({ values }) => (values.title === "hook" ? { ...values, tenant: "b" } : values)
    }
});
const projects = defineTable("projects", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { tasks: rel.hasMany((): AnyTableDef => tasks, { foreignKey: "projectId" }) },
    rls: [...signedIn]
});
const tasks = defineTable("tasks", {
    columns: { id: col.integer().primaryKey(), projectId: col.integer() },
    relations: { project: rel.belongsTo((): AnyTableDef => projects, { foreignKey: "projectId" }) },
    rls: [...signedIn],
    hooks: { beforeQuery: () => ({ filter: { projectId: ["==", 1] } }) }
});
/** Its writers add rows and read none. */
const inbox = defineTable("inbox", {
    columns: { id: col.integer().primaryKey(), tenant: col.text() },
    rls: [{ operation: "insert", access: "authenticated" }],
    hooks: { beforeQuery: () => ({ filter: { tenant: ["==", "a"] } }) }
});
const tables = [docs, projects, tasks, inbox];

const SEED = `
    TRUNCATE docs, projects, tasks, inbox CASCADE;
    INSERT INTO docs (id, code, title, tenant, deleted_at) VALUES (1, 'c1', 'one', 'a', NULL), (2, 'c2', 'two', 'a', NULL), (3, 'c3', 'three', 'b', NULL), (4, 'c4', 'four', 'a', now());
    INSERT INTO projects VALUES (1, 'p1'), (2, 'p2');
    INSERT INTO tasks (id, project_id) VALUES (1, 1), (2, 1), (3, 2);`;
const TRIGGERS = `
    CREATE FUNCTION before_docs() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = 'before trigger' THEN NEW.tenant := 'b'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER t1 BEFORE INSERT OR UPDATE ON docs FOR EACH ROW EXECUTE FUNCTION before_docs();
    CREATE FUNCTION after_docs() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = 'after trigger' THEN UPDATE docs SET tenant = 'b', title = 'moved' WHERE id = NEW.id; END IF; RETURN NULL; END $$;
    CREATE TRIGGER t2 AFTER INSERT OR UPDATE ON docs FOR EACH ROW EXECUTE FUNCTION after_docs();`;

const ADDED = { id: 9, code: "c9", title: "new", tenant: "b" };
const MOVED = { tenant: "b" };
const MINIMAL = { Prefer: "return=minimal" };

let stand: PgliteStand;
let socket: PgliteSocket;
beforeAll(async () => {
    stand = await pgliteStand(tables, "", { policies: true, beforeRead: TRIGGERS });
    socket = await pgliteSocket(tables, "", () => mockWssInstance!);
});
afterAll(async () => {
    await stand.close();
    await socket.close();
});

type Way = () => Promise<unknown>;
const STATE = `SELECT (SELECT json_agg(d ORDER BY id) FROM docs d) AS docs, (SELECT json_agg(t ORDER BY id) FROM tasks t) AS tasks, (SELECT json_agg(i ORDER BY id) FROM inbox i) AS inbox`;

/** Each way in on its own fresh rows: how it was answered, and whether anything was stored. */
async function outcomes(ways: Record<string, Way>, db = stand.db): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [name, way] of Object.entries(ways)) {
        await db.exec(SEED);
        const before = (await db.query(STATE)).rows;
        const answer = await way();
        const wrote = JSON.stringify((await db.query(STATE)).rows) !== JSON.stringify(before);
        out[name] = `${String(answer)}, ${wrote ? "written" : "nothing written"}`;
    }
    return out;
}
const all = (ways: Record<string, Way>, outcome: string) => Object.fromEntries(Object.keys(ways).map(name => [name, outcome]));
const REFUSED = "WRITE_DENIED, nothing written";

const rest = (method: string, path: string, body?: unknown, headers?: Record<string, string>): Way => async () => {
    const answer = await stand.rest(PLAIN, path, method, body, headers);
    if (answer.status === 403) return answer.body.error?.code;
    return answer.status;
};
const caught = (run: () => Promise<unknown>): Way => () => run().then(() => "answered", (error: { code?: string }) => error.code);

describe("a write that would put a row outside its writer's beforeQuery scope", () => {
    it("is refused over REST, on every route", async () => {
        const ways = {
            "POST": rest("POST", "docs", ADDED),
            "POST minimal": rest("POST", "docs", ADDED, MINIMAL),
            "PATCH": rest("PATCH", "docs/1", MOVED),
            "PATCH minimal": rest("PATCH", "docs/1", MOVED, MINIMAL),
            "PUT": rest("PUT", "docs/1", MOVED),
            "upsert, a new row": rest("POST", "docs?onConflict=code", ADDED),
            "upsert, a stored row": rest("POST", "docs?onConflict=code", { id: 1, code: "c1", ...MOVED }),
            "upsert minimal": rest("POST", "docs?onConflict=code", { id: 1, code: "c1", ...MOVED }, MINIMAL),
            "bulk create": rest("POST", "docs/bulk", { rows: [{ ...ADDED, tenant: "a" }, { ...ADDED, id: 10, code: "c10" }] }),
            "bulk create minimal": rest("POST", "docs/bulk", { rows: [ADDED] }, MINIMAL),
            "bulk upsert, a new row": rest("POST", "docs/bulk", { rows: [ADDED], upsert: true }),
            "bulk upsert, a stored row": rest("POST", "docs/bulk", { rows: [{ id: 1, code: "c1", ...MOVED }], upsert: true }),
            "bulk upsert minimal": rest("POST", "docs/bulk", { rows: [{ id: 1, code: "c1", ...MOVED }], upsert: true }, MINIMAL),
            "bulk PATCH, one row of two": rest("PATCH", "docs/bulk", { updates: [{ id: 1, data: { title: "kept" } }, { id: 2, data: MOVED }] }),
            "bulk PATCH minimal": rest("PATCH", "docs/bulk", { updates: [{ id: 1, data: MOVED }] }, MINIMAL),
            "update by filter": rest("PATCH", "docs/bulk", { where: { code: ["==", "c1"] }, data: MOVED }),
            "update by filter minimal": rest("PATCH", "docs/bulk", { where: { code: ["==", "c1"] }, data: MOVED }, MINIMAL),
            "batch create": rest("POST", "_batch", { operations: [{ op: "create", table: "docs", values: ADDED }] }),
            "batch update": rest("POST", "_batch", { operations: [{ op: "update", table: "docs", id: 1, values: MOVED }] }),
            "batch upsert": rest("POST", "_batch", { operations: [{ op: "upsert", table: "docs", values: { id: 1, code: "c1", ...MOVED } }] }),
            "batch minimal": rest("POST", "_batch", { operations: [{ op: "update", table: "docs", id: 1, values: MOVED }] }, MINIMAL),
            "POST on a parent path": rest("POST", "projects/2/tasks", { id: 9 }),
            "PATCH on a parent path": rest("PATCH", "projects/1/tasks/1", { projectId: 2 }),
            "PATCH of the relation": rest("PATCH", "tasks/1", { project: 2 }),
            "restore from the trash": rest("PATCH", "docs/4", { deletedAt: null, ...MOVED })
        };
        expect(await outcomes(ways)).toEqual(all(ways, REFUSED));
    });

    it("is refused when a hook, a default or a trigger is what moves it", async () => {
        const inScope = { id: 9, code: "c9", tenant: "a" };
        const ways = {
            "a default": rest("POST", "docs", { id: 9, code: "c9" }),
            "a default, minimal": rest("POST", "docs", { id: 9, code: "c9" }, MINIMAL),
            "a default, in bulk": rest("POST", "docs/bulk", { rows: [{ id: 9, code: "c9" }] }),
            ...Object.fromEntries(["hook", "before trigger", "after trigger"].flatMap(title => [
                [`${title}: create`, rest("POST", "docs", { ...inScope, title })],
                [`${title}: create minimal`, rest("POST", "docs", { ...inScope, title }, MINIMAL)],
                [`${title}: bulk create`, rest("POST", "docs/bulk", { rows: [{ ...inScope, title }] })],
                [`${title}: update`, rest("PATCH", "docs/1", { title })],
                [`${title}: update by filter`, rest("PATCH", "docs/bulk", { where: { code: ["==", "c1"] }, data: { title } })]
            ]))
        };
        expect(await outcomes(ways)).toEqual(all(ways, REFUSED));
    });

    it("is refused in process, as the user", async () => {
        const mine = (await stand.sdk(PLAIN)).table("docs");
        const ways = {
            create: caught(() => mine.create(ADDED)),
            "create, nothing returned": caught(() => mine.create(ADDED, undefined, { returning: false })),
            update: caught(() => mine.update(1, MOVED)),
            upsert: caught(() => mine.upsert({ id: 1, code: "c1", ...MOVED })),
            createMany: caught(() => mine.createMany([ADDED])),
            updateMany: caught(() => mine.updateMany([{ id: 1, data: MOVED }])),
            updateWhere: caught(() => mine.updateWhere({ where: { code: ["==", "c1"] } }, MOVED))
        };
        expect(await outcomes(ways)).toEqual(all(ways, REFUSED));
    });

    it("is refused to an MCP client", async () => {
        const context = {
            driver: stand.driver,
            tables: compileSchema(tables).map(table => table.descriptor),
            caller: { uid: PLAIN.uid, roles: ["user"], scopes: ["data:read", "data:write"], clientId: "mcp_test" }
        };
        const tool = (name: string, args: Record<string, unknown>) => caught(async () => MCP_TOOLS.find(each => each.name === name)!.run(args, context));
        const ways = {
            create_row: tool("create_row", { table: "docs", data: ADDED }),
            update_row: tool("update_row", { table: "docs", id: "1", data: MOVED })
        };
        expect(await outcomes(ways)).toEqual(all(ways, REFUSED));
        expect(await outcomes({ inScope: tool("update_row", { table: "docs", id: "1", data: { title: "edited" } }) })).toEqual({ inScope: "answered, written" });
    });

    it("is refused over the socket", async () => {
        const send = await socket.connect(["user"]);
        const save = (payload: Record<string, unknown>): Way => async () => {
            const answer = await send("SAVE", { path: "docs", ...payload });
            return answer.payload?.error?.code ?? answer.type;
        };
        const ways = {
            create: save({ values: ADDED, status: "new" }),
            update: save({ id: 1, values: MOVED, status: "existing" }),
            upsert: save({ id: 1, values: { id: 1, code: "c1", ...MOVED }, status: "existing", upsert: true })
        };
        expect(await outcomes(ways, socket.db)).toEqual(all(ways, REFUSED));
        expect(await outcomes({ inScope: save({ id: 1, values: { title: "edited" }, status: "existing" }) }, socket.db)).toEqual({ inScope: "SAVE_SUCCESS, written" });
    });
});

it("still answers what stays in the scope, and what a hidden row does", async () => {
    expect(await outcomes({
        create: rest("POST", "docs", { ...ADDED, tenant: "a" }),
        update: rest("PATCH", "docs/1", { title: "edited" }),
        restore: rest("PATCH", "docs/4", { deletedAt: null }),
        "upsert on a hidden row": rest("POST", "docs?onConflict=code", { id: 3, code: "c3", tenant: "a" })
    })).toEqual({
        create: "201, written",
        update: "200, written",
        restore: "200, written",
        "upsert on a hidden row": "404, nothing written"
    });
});

it("keeps the two ways that do write such a row, as they were", async () => {
    expect(await outcomes({
        "a parent takes the row": rest("PATCH", "projects/2", { tasks: [1] }),
        "a parent lets its rows go": rest("PATCH", "projects/1", { tasks: [] }),
        "a row its writer may not read, asked back": rest("POST", "inbox", { id: 1, tenant: "b" }),
        "the same, minimal": rest("POST", "inbox", { id: 1, tenant: "b" }, MINIMAL),
        "the same, bulk and minimal": rest("POST", "inbox/bulk", { rows: [{ id: 1, tenant: "b" }, { id: 2, tenant: "b" }] }, MINIMAL)
    })).toEqual({
        "a parent takes the row": "200, written",
        "a parent lets its rows go": "200, written",
        "a row its writer may not read, asked back": REFUSED,
        "the same, minimal": "204, written",
        "the same, bulk and minimal": "200, written"
    });
});
