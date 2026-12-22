/**
 * A filter value the column's type cannot hold is the caller's mistake: REST
 * answers it 400 INVALID_FILTER_VALUE. The socket answered INTERNAL_ERROR, in
 * production "An unexpected error occurred", which is what a database that is
 * down looks like.
 *
 * The real driver and the real socket handler, over PGlite.
 */
import { describe, it, expect, jest, beforeAll, afterAll, afterEach } from "@jest/globals";
import { col, defineTable } from "@corabase/types";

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

import { pgliteSocket, type Frame, type PgliteSocket } from "./helpers/pglite-socket";

const readings = defineTable("readings", {
    columns: { id: col.integer().primaryKey(), n: col.integer(), day: col.date() },
    rls: "admin-only"
});

let socket: PgliteSocket;
let send: (type: string, payload: Record<string, unknown>) => Promise<Frame>;
const nodeEnv = process.env.NODE_ENV;

beforeAll(async () => {
    socket = await pgliteSocket([readings], "INSERT INTO readings VALUES (1, 1, '2026-01-01')", () => mockWssInstance!);
    send = await socket.connect(["user"]);
});
afterEach(() => { process.env.NODE_ENV = nodeEnv; });
afterAll(() => socket.close());

describe("a value a column's type cannot hold, over the socket", () => {
    it.each(["test", "production"])("is refused as the caller's, naming the value (NODE_ENV=%s)", async (env) => {
        process.env.NODE_ENV = env;
        for (const type of ["FETCH_COLLECTION", "COUNT"]) {
            const answer = await send(type, { path: "readings", filter: { n: ["==", "1.5"] } });
            expect(answer.payload?.error).toMatchObject({ code: "INVALID_FILTER_VALUE", details: { dbCode: "22P02" } });
            expect(answer.payload?.error?.message).toContain("\"1.5\"");
            expect(answer.payload?.error?.message).not.toMatch(/select|Failed query/i);
        }
    });

    it("leaves a failure that is the server's an INTERNAL_ERROR", async () => {
        await socket.db.exec("ALTER TABLE readings RENAME COLUMN day TO moved");
        try {
            const answer = await send("FETCH_COLLECTION", { path: "readings" });
            expect(answer.payload?.error?.code).toBe("INTERNAL_ERROR");
        } finally {
            await socket.db.exec("ALTER TABLE readings RENAME COLUMN moved TO day");
        }
    });
});
