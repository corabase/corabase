/**
 * A backend over an in-process Postgres (PGlite), from table definitions: the
 * tables created from their own plan, the catalogue read back, and the real
 * driver, realtime and history services on top. `rest` sends one request
 * through the real REST routes as a signed-in user; `driver.withAuth(user)`
 * is the in-process door for the same caller.
 */
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { buildSdkData, compileSchema } from "@corabase/common";
import type { HonoEnv } from "@corabase/server";
import type { AnyTableDef, User } from "@corabase/types";

import { RestApiGenerator } from "../../../server/src/api/rest/api-generator";
import { errorHandler } from "../../../server/src/api/errors";
import { PostgresBackendDriver } from "../../src/PostgresBackendDriver";
import { ensureHistoryTableExists } from "../../src/history/ensure-history-table";
import { HistoryService } from "../../src/history/HistoryService";
import { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry";
import { readCatalogueSchema } from "../../src/schema/catalogue-schema";
import { planSchema } from "../../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl";
import { RealtimeService } from "../../src/services/realtimeService";
import { testUser } from "./spg-b-fixtures";
import { pgliteNodePg } from "./spg-b-pglite-node-pg";

export type Row = Record<string, unknown>;

/** What a data route answers: a row, a page of them, a count, or an error. */
export interface RestBody extends Row {
    data?: Row[];
    meta?: { hasMore?: boolean; nextCursor?: string; written?: number };
    error?: { code: string; message: string };
}

/** A signed-in caller with no special role. */
export const PLAIN = testUser({ uid: "plain", roles: ["user"] });
export const ADMIN = testUser({ uid: "admin", roles: ["admin"] });

export async function pgliteStand(defs: readonly AnyTableDef[], seed: string) {
    const compiled = compileSchema(defs);
    const db = new PGlite();
    await db.waitReady;
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const client = {
        query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows })
    };
    const catalogue = await readCatalogueSchema({ client, tables: compiled.map(table => table.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const history = new HistoryService(orm, undefined, { ...await ensureHistoryTableExists(orm), pruneOnRecord: false });
    const realtime = new RealtimeService(orm, registry);
    const driver = new PostgresBackendDriver(orm, realtime, registry, undefined, undefined, history);
    realtime.setDataDriver(driver);
    await db.exec(seed);

    const routes = new RestApiGenerator({ descriptors: compiled.map(table => table.descriptor) }, driver).generateRoutes();
    const rest = async (user: User, path: string, method = "GET", body?: unknown): Promise<{ status: number; body: RestBody }> => {
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.use("/api/data/*", async (c, next) => {
            c.set("user", user);
            c.set("driver", await driver.withAuth(user));
            await next();
        });
        app.route("/api/data", routes);
        const response = await app.request(`/api/data/${path}`, {
            method,
            headers: { "Content-Type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        const answer: RestBody = await response.json();
        return { status: response.status, body: answer };
    };
    /** The in-process SDK for `user`; without one, the trusted server plane. */
    const sdk = async (user?: User) => buildSdkData(user ? await driver.withAuth(user) : driver);
    const rows = async (statement: string): Promise<Row[]> => (await db.query<Row>(statement)).rows;

    return {
        db, driver, realtime, registry, rest, rows, sdk,
        close: async () => {
            await realtime.destroy();
            await db.close();
        }
    };
}

export type PgliteStand = Awaited<ReturnType<typeof pgliteStand>>;
