/**
 * The real driver over PGlite behind the real socket handler, one socket per
 * caller. The suite mocks `ws`'s server (`jest.mock` is hoisted per file) and
 * hands over the instance the mock made.
 */
import { Server } from "http";
import { jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { AnyTableDef } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { planSchema } from "../../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../../src/PostgresBackendDriver";
import { RealtimeService } from "../../src/services/realtimeService";
import { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry";
import { createPostgresWebSocket } from "../../src/websocket";
import { pgliteNodePg } from "./spg-b-pglite-node-pg";
import { fakeAuthAdapter } from "./spg-c-socket";

type Row = Record<string, unknown>;
export interface Frame {
    type: string;
    requestId?: string;
    subscriptionId?: string;
    payload?: { row?: Row; rows?: Row[]; error?: { code?: string; message?: string; details?: unknown } };
    [key: string]: unknown;
}

export interface PgliteSocket {
    db: PGlite;
    driver: PostgresBackendDriver;
    /** One socket signed in with `roles`: sends a frame, answers the frame that came back for it. */
    connect(roles: string[]): Promise<(type: string, payload: Row) => Promise<Frame>>;
    close(): Promise<void>;
}

export async function pgliteSocket(
    definitions: AnyTableDef[],
    seed: string,
    server: () => { on: jest.Mock }
): Promise<PgliteSocket> {
    const compiled = compileSchema(definitions);
    const db = new PGlite();
    await db.waitReady;
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({
        client: { query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows }) },
        tables: compiled.map(t => t.descriptor),
        defaultSchema: "public"
    });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const realtime = new RealtimeService(orm, registry);
    const driver = new PostgresBackendDriver(orm, realtime, registry);
    realtime.setDataDriver(driver);
    await db.exec(seed);
    createPostgresWebSocket({ server: {} as Server, realtimeService: realtime, driver, authAdapter: fakeAuthAdapter({
        verifyToken: async (token: string) => ({
            uid: "u1", email: "", roles: token.split(","), isAdmin: token.split(",").includes("admin"), isAnonymous: false
        })
    }) });

    let sent = 0;
    return {
        db,
        driver,
        connect: async roles => {
            const handlers: Record<string, (raw: Buffer) => Promise<void>> = {};
            const frames: Frame[] = [];
            const ws = {
                send: (data: string) => { frames.push(JSON.parse(data) as Frame); },
                on: (event: string, handler: (raw: Buffer) => Promise<void>) => { handlers[event] = handler; },
                readyState: 1,
                close: () => { ws.readyState = 3; },
                terminate: () => { ws.readyState = 3; }
            };
            const connection = server().on.mock.calls.find(call => call[0] === "connection")!;
            (connection[1] as (socket: unknown) => void)(ws);
            const send = async (type: string, payload: Row): Promise<Frame> => {
                const requestId = `r${++sent}`;
                await handlers.message(Buffer.from(JSON.stringify({ type, requestId, payload })));
                const answer = frames.find(frame => frame.requestId === requestId);
                if (!answer) throw new Error(`no answer to ${type}: ${JSON.stringify(frames)}`);
                return answer;
            };
            await send("AUTHENTICATE", { token: roles.join(",") });
            return send;
        },
        close: async () => {
            await realtime.destroy();
            await db.close();
        }
    };
}
