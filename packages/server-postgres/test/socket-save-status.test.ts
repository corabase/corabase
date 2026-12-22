/**
 * A `SAVE` frame's `status` decides which checks the write gets, and a frame
 * is whatever its sender wrote. With an id and no status, or a word nobody
 * knows, the statement was an UPDATE of the stored row while every check read
 * a create: the row changed hands (`created_by`, `created_at`), was trashed
 * past a `beforeDelete` that refuses, and was edited while in the trash.
 *
 * The real driver and the real socket handler, over PGlite.
 */
import { describe, it, expect, jest, beforeAll, beforeEach, afterAll } from "@jest/globals";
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

const docs = defineTable("docs", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        title: col.text().notNull(),
        createdBy: col.text().onCreateUser(),
        createdAt: col.timestamp({ withTimezone: true }).onCreateNow(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    softDelete: { field: "deletedAt" },
    hooks: { beforeDelete: () => false },
    rls: "admin-only"
});

let socket: PgliteSocket;
let send: (type: string, payload: Record<string, unknown>) => Promise<Frame>;

beforeAll(async () => {
    socket = await pgliteSocket([docs], "", () => mockWssInstance!);
    send = await socket.connect(["user"]);
});
beforeEach(async () => {
    await socket.db.exec(`
        TRUNCATE docs RESTART IDENTITY;
        INSERT INTO docs (title, created_by, created_at, deleted_at) VALUES
            ('live', 'owner', '2020-01-01T00:00:00Z', NULL),
            ('trashed', 'owner', '2020-01-01T00:00:00Z', '2021-01-01T00:00:00Z');
    `);
});
afterAll(() => socket.close());

const stored = async (id: number) => (await socket.db.query<Record<string, unknown>>(
    "SELECT title, created_by, (created_at AT TIME ZONE 'UTC')::date::text AS created, deleted_at IS NOT NULL AS trashed FROM docs WHERE id = $1", [id]
)).rows[0];
const LIVE = { title: "live", created_by: "owner", created: "2020-01-01", trashed: false };

describe("a SAVE frame with an id and no status", () => {
    it("updates the row, and leaves who made it and when", async () => {
        const answer = await send("SAVE", { path: "docs", id: 1, values: { title: "edited" } });
        expect(answer.type).toBe("SAVE_SUCCESS");
        expect(await stored(1)).toEqual({ ...LIVE, title: "edited" });
    });

    it("cannot trash the row: that is a delete, which `beforeDelete` refuses", async () => {
        const answer = await send("SAVE", { path: "docs", id: 1, values: { deletedAt: "2026-01-01T00:00:00Z" } });
        expect(answer.payload?.error?.code).toBe("FIELD_NOT_WRITABLE");
        expect(await stored(1)).toEqual(LIVE);
    });

    it("answers a row in the trash as not found", async () => {
        const answer = await send("SAVE", { path: "docs", id: 2, values: { title: "edited" } });
        expect(answer.payload?.error?.code).toBe("NOT_FOUND");
        expect((await stored(2)).title).toBe("trashed");
    });
});

describe("a SAVE frame whose status says something else", () => {
    it("is refused when nobody knows the word, and writes nothing", async () => {
        for (const id of [1, 2]) {
            const answer = await send("SAVE", { path: "docs", id, values: { title: "edited" }, status: "foo" });
            expect(answer.payload?.error?.code).toBe("BAD_REQUEST");
        }
        expect(await stored(1)).toEqual(LIVE);
        expect((await stored(2)).title).toBe("trashed");
    });

    it("is refused when it updates a row it does not name, instead of inserting one", async () => {
        const answer = await send("SAVE", { path: "docs", values: { title: "nobody's" }, status: "existing" });
        expect(answer.payload?.error?.code).toBe("BAD_REQUEST");
        expect((await socket.db.query("SELECT id FROM docs")).rows).toHaveLength(2);
    });

    it("keeps what the SDK sends working: a create, an update, and a create without a status", async () => {
        const created = await send("SAVE", { path: "docs", values: { title: "new" }, status: "new" });
        expect(created.payload?.row).toMatchObject({ id: 3, title: "new", createdBy: "u1" });
        const updated = await send("SAVE", { path: "docs", id: 3, values: { title: "newer" }, status: "existing" });
        expect(updated.payload?.row).toMatchObject({ id: 3, title: "newer" });
        const bare = await send("SAVE", { path: "docs", values: { title: "bare" } });
        expect(bare.payload?.row).toMatchObject({ id: 4, title: "bare", createdBy: "u1" });
        const taken = await send("SAVE", { path: "docs", id: 1, values: { title: "taken" }, status: "new" });
        expect(taken.payload?.error?.code).toBe("PG_23505");
    });
});

describe("the driver, reached without a status", () => {
    it("holds the same rule for a caller in process", async () => {
        const saving = { path: "docs", id: 1, values: { title: "edited" } };
        // A plain-JavaScript caller: the type requires the status.
        await Reflect.apply(socket.driver.save, socket.driver, [saving]);
        expect(await stored(1)).toEqual({ ...LIVE, title: "edited" });
        await expect(Reflect.apply(socket.driver.save, socket.driver, [{ ...saving, status: "foo" }]))
            .rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
});
