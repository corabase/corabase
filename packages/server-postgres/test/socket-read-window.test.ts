/**
 * A socket's list read takes REST's window: `page` counts pages of `limit`,
 * and an offset that is not a whole number of 0 or more is refused. `page`
 * was dropped, so page two answered page one's rows, and `offset: -1`
 * answered the first page.
 *
 * The real driver and the real socket handler, over PGlite.
 */
import { describe, it, expect, jest, beforeAll, afterAll } from "@jest/globals";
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

const items = defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });

let socket: PgliteSocket;
let send: (type: string, payload: Record<string, unknown>) => Promise<Frame>;

beforeAll(async () => {
    socket = await pgliteSocket([items], "INSERT INTO items SELECT generate_series(1, 5)", () => mockWssInstance!);
    send = await socket.connect(["user"]);
});
afterAll(() => socket.close());

const read = (window: Record<string, unknown>) => send("FETCH_COLLECTION", { path: "items", orderBy: [["id", "asc"]], ...window });
const idsOf = (frame: Frame) => frame.payload?.rows?.map(row => row.id);

describe("a FETCH_COLLECTION frame's window", () => {
    it("answers the page asked for", async () => {
        expect(idsOf(await read({ limit: 2, page: 1 }))).toEqual([1, 2]);
        expect(idsOf(await read({ limit: 2, page: 2 }))).toEqual([3, 4]);
        expect(idsOf(await read({ limit: 2, offset: 3 }))).toEqual([4, 5]);
        expect(idsOf(await read({ limit: 2, offset: null }))).toEqual([1, 2]);
    });

    it("refuses what REST refuses, by REST's codes", async () => {
        const codeOf = async (window: Record<string, unknown>) => (await read(window)).payload?.error?.code;
        expect(await codeOf({ limit: 2, offset: -1 })).toBe("INVALID_OFFSET");
        expect(await codeOf({ limit: 2, offset: "1" })).toBe("INVALID_OFFSET");
        expect(await codeOf({ limit: 2, page: 0 })).toBe("INVALID_PAGE");
        expect(await codeOf({ limit: 2, page: 1.5 })).toBe("INVALID_PAGE");
        expect(await codeOf({ limit: 2, page: 2, offset: 2 })).toBe("PAGE_WITH_OFFSET");
    });
});
