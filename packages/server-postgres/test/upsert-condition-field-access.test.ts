/**
 * An upsert's `where` is a read of the stored row, judged by the columns' read
 * rules as `updateWhere`'s filter is.
 *
 * `saveMany({ upsert, conflictWhere: { salary: [">", 200000] } })` rewrites the
 * stored row or leaves it, and answers only the rows it wrote: a caller who may
 * not read `salary` learned it one comparison at a time. REST refused the
 * filter; a caller-scoped `context.data` write reached the driver unchecked.
 * On a real Postgres (PGlite), along each way `saveMany` writes: a batch in one
 * statement, a single row, and row by row after reading the stored row.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { withFieldViewer } from "../src/services/field-viewer";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const staff = defineTable("staff", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        ssn: col.text().private(),
        salary: col.integer().access({ read: ["hr"] })
    },
    rls: "admin-only"
});
// The same columns behind a hook, which makes every upsert read its stored row first.
const hookedStaff = defineTable("hooked_staff", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        ssn: col.text().private(),
        salary: col.integer().access({ read: ["hr"] })
    },
    hooks: { beforeSave: ({ values }) => values },
    rls: "admin-only"
});
// Restricts nothing of its own: only the related table's rule can refuse.
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    relations: { author: rel.belongsTo(() => staff) },
    rls: "admin-only"
});

const COMPILED = compileSchema([staff, hookedStaff, posts]);
const queryable = (db: PGlite) => ({ query: async <T = unknown>(s: string, v?: unknown[]) => ({ rows: (await db.query<T>(s, v)).rows }) });

let db: PGlite;
let driver: PostgresBackendDriver;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(renderPostgresDdl(planSchema(COMPILED, { databaseExtensions: [] }), { includePolicies: false, includeSearch: false, includeVector: false }));
    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: COMPILED.map(t => t.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(COMPILED);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    driver = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);
});

beforeEach(async () => {
    await db.exec(`
        TRUNCATE staff, hooked_staff, posts CASCADE;
        INSERT INTO staff (id, name, ssn, salary) VALUES (1, 'stored', '123-45-6789', 250000), (2, 'stored', '999-00-0000', 90000);
        INSERT INTO hooked_staff SELECT * FROM staff;
        INSERT INTO posts (id, title, author_id) VALUES (1, 'stored', 1), (2, 'stored', 2);
    `);
});

afterAll(async () => {
    await db.close();
});

const editor = { roles: ["editor"] };
const hr = { roles: ["hr"] };
type Upsert = Parameters<PostgresBackendDriver["saveMany"]>[0];

/** The error's code, or how many rows the upsert said it wrote. */
async function upsert(viewer: { roles: string[] } | undefined, request: Omit<Upsert, "upsert">): Promise<string> {
    const run = () => driver.saveMany({ ...request, upsert: true });
    try {
        return `wrote ${(await (viewer ? withFieldViewer(viewer, run) : run())).length}`;
    } catch (error) {
        return typeof error === "object" && error !== null && "code" in error ? String(error.code) : String(error);
    }
}

async function untouched(table: string, column: string): Promise<boolean> {
    const { rows } = await db.query<{ value: string }>(`SELECT "${column}" AS value FROM "${table}"`);
    return rows.length === 2 && rows.every(row => row.value === "stored");
}

const named = (...ids: number[]) => ids.map(id => ({ id, name: "probed" }));
const titled = (...ids: number[]) => ids.map(id => ({ id, title: "probed" }));

describe.each([
    ["a batch", "staff", [1, 2]],
    ["a single row", "staff", [1]],
    ["row by row, the stored row read first", "hooked_staff", [1, 2]],
    ["a single row, the stored row read first", "hooked_staff", [1]]
])("an upsert conditioned on a column of its own table: %s", (_way, path, ids) => {
    it("is refused for a caller without the column's role, and writes nothing", async () => {
        expect(await upsert(editor, { path, rows: named(...ids), conflictWhere: { salary: [">", 200000] } })).toBe("FIELD_NOT_READABLE");
        expect(await upsert(editor, { path, rows: named(...ids), conflictWhere: { salary: [">", 900000] } })).toBe("FIELD_NOT_READABLE");
        expect(await untouched(path, "name")).toBe(true);
    });

    it("answers a private column as one the table does not have", async () => {
        const right = await upsert(editor, { path, rows: named(...ids), conflictWhere: { ssn: ["like", "123%"] } });
        const missing = await upsert(editor, { path, rows: named(...ids), conflictWhere: { nothing: ["==", "x"] } });
        expect(right).not.toMatch(/^wrote/);
        expect(right).toBe(missing);
        expect(await untouched(path, "name")).toBe(true);
    });

    it("runs for a caller with the role, and for trusted server code", async () => {
        expect(await upsert(hr, { path, rows: named(...ids), conflictWhere: { salary: [">", 200000] } })).toBe("wrote 1");
        expect(await upsert(undefined, { path, rows: named(...ids), conflictWhere: { ssn: ["like", "123%"] } })).toBe("wrote 1");
    });

    it("runs on a readable column", async () => {
        expect(await upsert(editor, { path, rows: named(...ids), conflictWhere: { name: ["==", "stored"] } })).toBe(`wrote ${ids.length}`);
    });
});

describe.each([["a batch", [1, 2]], ["a single row", [1]]])("an upsert conditioned on a related table's column: %s", (_way, ids) => {
    it("is refused for a caller without the column's role, and writes nothing", async () => {
        expect(await upsert(editor, { path: "posts", rows: titled(...ids), conflictWhere: { "author.salary": [">", 200000] } })).toBe("FIELD_NOT_READABLE");
        expect(await upsert(editor, { path: "posts", rows: titled(...ids), conflictWhere: { "author.ssn": ["like", "123%"] } })).toBe("UNKNOWN_FILTER_FIELD");
        expect(await untouched("posts", "title")).toBe(true);
    });

    it("runs for a caller with the role", async () => {
        expect(await upsert(hr, { path: "posts", rows: titled(...ids), conflictWhere: { "author.salary": [">", 200000] } })).toBe("wrote 1");
    });
});
