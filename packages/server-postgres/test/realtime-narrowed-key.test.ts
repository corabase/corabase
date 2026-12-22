/**
 * A credential that loses a scope loses the live subscriptions it opened.
 *
 * A socket's identity is re-read on a timer and before each frame, and a change
 * re-judges what the socket holds. Scopes were not part of what was judged: a
 * key whose `data:read:notes` was taken away was refused a new subscription to
 * `notes` and went on receiving every row of the one it had, for as long as
 * the socket stayed open.
 *
 * Real keys in a real table, real sockets, and both shapes of the realtime
 * side: one service, and the routed composite a multi-source project has.
 */
import http from "http";
import WebSocket from "ws";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { resolveApiKey, type ApiKeyStore } from "@corabase/server";

import { createApiKeyStore } from "../../server/src/auth/api-keys/api-key-store";
import { createRoutedRealtimeService } from "../../server/src/services/routed-realtime-service";
import { createPostgresWebSocket, type SocketRealtimeService } from "../src/websocket";
import { fakeAuthAdapter } from "./helpers/spg-c-socket";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const authors = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { notes: rel.hasMany(() => notes, { foreignKey: "author_id" }) },
    rls: "admin-only"
});
const notes: AnyTableDef = defineTable("notes", {
    columns: { id: col.integer().primaryKey(), title: col.text(), author_id: col.integer() },
    relations: { author: rel.belongsTo(() => authors, { localKey: "author_id" }) },
    rls: "admin-only"
});
const docs = defineTable("docs", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    rls: "admin-only"
});

interface Frame {
    type: string;
    requestId?: string;
    subscriptionId?: string;
    channel?: string;
    rows?: unknown[];
    payload?: { error?: { code?: string; message?: string } | string };
}

const RECHECK_MS = 250;
let stand: PgliteStand;
let keys: ApiKeyStore;
const servers: http.Server[] = [];
const sockets: WebSocket[] = [];

beforeAll(async () => {
    stand = await pgliteStand([authors, notes, docs], `
        INSERT INTO authors (id, name) VALUES (1, 'Ada');
        INSERT INTO notes (id, title, author_id) VALUES (1, 'first', 1);
        INSERT INTO docs (id, title) VALUES (1, 'manual');
    `);
    const store = createApiKeyStore(stand.driver);
    if (!store) throw new Error("the driver has no SQL admin");
    keys = store;
    await keys.ensureTable();
}, 300_000);

afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});
afterAll(async () => {
    // The terminated sockets' close handlers run a turn later.
    await pause(50);
    await stand?.close();
});

const errorCode = (frame: Frame) => typeof frame.payload?.error === "object" ? frame.payload.error.code : undefined;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function mintKey(scopes: string[], expires_at: string | null = null) {
    return keys.createApiKey({ name: "worker", kind: "service", scopes, roles: [], owner_uid: null, rate_limit: null, expires_at }, "admin");
}

/** A connected client, signed in with `token`. */
async function connect(token: string, options: {
    routed?: boolean;
    dataRateLimit?: () => Promise<{ allowed: boolean; retryAfterMs: number }>;
    adapterScopes?: () => string[] | undefined;
} = {}) {
    const realtimeService: SocketRealtimeService = options.routed
        ? createRoutedRealtimeService({ providers: { "(default)": stand.realtime }, defaultKey: "(default)", resolveKey: () => "(default)" })
        : stand.realtime;
    const server = http.createServer();
    servers.push(server);
    createPostgresWebSocket({
        server,
        realtimeService,
        driver: stand.driver,
        auth: { requireAuth: true },
        authAdapter: fakeAuthAdapter({
            verifyToken: async () => ({ uid: "u1", email: "", roles: ["editor"], isAdmin: false, scopes: options.adapterScopes?.() })
        }),
        resolveApiKey: (key) => resolveApiKey(keys, key),
        identityRecheckIntervalMs: RECHECK_MS,
        ...(options.dataRateLimit ? { dataRateLimit: options.dataRateLimit } : {})
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");

    const ws = new WebSocket(`ws://127.0.0.1:${address.port}`);
    sockets.push(ws);
    const frames: Frame[] = [];
    ws.on("message", (data) => frames.push(JSON.parse(data.toString()) as Frame));
    const closed = new Promise<number>(resolve => ws.once("close", code => resolve(code)));
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    const send = (type: string, payload: Record<string, unknown>, requestId?: string) => ws.send(JSON.stringify({ type, payload, requestId }));
    const waitFor = async (what: string, predicate: (frame: Frame) => boolean, from = 0): Promise<Frame> => {
        for (let i = 0; i < 500; i++) {
            const found = frames.slice(from).find(predicate);
            if (found) return found;
            await pause(10);
        }
        throw new Error(`no ${what}; got ${JSON.stringify(frames.slice(from))}`);
    };
    send("AUTHENTICATE", { token }, "auth");
    expect((await waitFor("sign-in", f => f.requestId === "auth")).type).toBe("AUTH_SUCCESS");
    return { ws, frames, send, waitFor, closed };
}

/** Write to `notes` as another writer would, and announce it. */
let revision = 0;
async function writeNote() {
    await stand.driver.save({ path: "notes", id: 1, values: { title: `secret ${++revision}` }, status: "existing" });
}

describe("a key whose scopes are edited", () => {
    it.each([["one service", false], ["the routed composite", true]])("ends the subscription it no longer covers, and keeps the other (%s)", async (_label, routed) => {
        const key = await mintKey(["data:read:notes", "data:read:docs"]);
        const client = await connect(key.key, { routed });
        client.send("subscribe_collection", { path: "notes", subscriptionId: "notes" });
        client.send("subscribe_one", { path: "notes", id: 1, subscriptionId: "note" });
        client.send("subscribe_collection", { path: "docs", subscriptionId: "docs" });
        for (const id of ["notes", "note", "docs"]) await client.waitFor(`first frame of ${id}`, f => f.subscriptionId === id);

        const from = client.frames.length;
        await keys.updateApiKey(key.id, { scopes: ["data:read:docs"] });
        for (const id of ["notes", "note"]) {
            const ended = await client.waitFor(`refusal of ${id}`, f => f.subscriptionId === id, from);
            expect(errorCode(ended)).toBe("SCOPE_MISSING");
        }

        await writeNote();
        await stand.driver.save({ path: "docs", id: 1, values: { title: `manual ${revision}` }, status: "existing" });
        await client.waitFor("update of docs", f => f.subscriptionId === "docs" && f.type === "collection_update", from);
        await pause(500);
        expect(client.frames.slice(from).filter(f => f.type.endsWith("_update") && f.subscriptionId !== "docs")).toEqual([]);
        expect(client.ws.readyState).toBe(WebSocket.OPEN);
    });

    it("ends what reaches a table it lost through an include, a filter, a sort or a nested path", async () => {
        const key = await mintKey(["data:read"]);
        const client = await connect(key.key);
        const lists: Record<string, Record<string, unknown>> = {
            include: { path: "notes", include: ["author"] },
            filter: { path: "notes", filter: { "author.name": ["==", "Ada"] } },
            sort: { path: "authors", orderBy: [["count(notes)", "desc"]] },
            nested: { path: "authors/1/notes" },
            plain: { path: "notes" }
        };
        for (const [id, request] of Object.entries(lists)) client.send("subscribe_collection", { ...request, subscriptionId: id });
        client.send("subscribe_one", { path: "notes", id: 1, include: ["author"], subscriptionId: "one" });
        for (const id of [...Object.keys(lists), "one"]) {
            expect((await client.waitFor(`first frame of ${id}`, f => f.subscriptionId === id)).type).toMatch(/_update$/);
        }

        const from = client.frames.length;
        await keys.updateApiKey(key.id, { scopes: ["data:read:notes"] });
        for (const id of ["include", "filter", "sort", "nested", "one"]) {
            expect(errorCode(await client.waitFor(`refusal of ${id}`, f => f.subscriptionId === id, from))).toBe("SCOPE_MISSING");
        }
        await writeNote();
        await client.waitFor("update of plain", f => f.subscriptionId === "plain" && f.type === "collection_update", from);
    });

    it("delivers nothing from a refetch that was due when the scope went", async () => {
        const key = await mintKey(["data:read:notes", "data:read:docs"]);
        const client = await connect(key.key);
        client.send("subscribe_collection", { path: "notes", subscriptionId: "notes" });
        await client.waitFor("first frame", f => f.subscriptionId === "notes");

        const from = client.frames.length;
        await keys.updateApiKey(key.id, { scopes: ["data:read:docs"] });
        // The write's refetch is due 300 ms from now, past the recheck.
        await writeNote();
        await client.waitFor("refusal", f => f.subscriptionId === "notes" && errorCode(f) === "SCOPE_MISSING", from);
        const ended = client.frames.findIndex(f => f.subscriptionId === "notes" && errorCode(f) === "SCOPE_MISSING");
        await pause(700);
        expect(client.frames.slice(ended + 1).filter(f => f.subscriptionId === "notes")).toEqual([]);
    });

    it("refuses a subscription that was waiting on the rate limiter when the scope went", async () => {
        const key = await mintKey(["data:read:notes"]);
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const client = await connect(key.key, { dataRateLimit: async () => { await held; return { allowed: true, retryAfterMs: 0 }; } });
        client.send("subscribe_collection", { path: "notes", subscriptionId: "held" });
        // Past the socket's own allowance every subscribe asks the limiter. Refused ones spend it without a read.
        for (let i = 0; i < 1010; i++) client.send("subscribe_collection", { path: "notes", limit: -1, subscriptionId: "spent" });
        client.send("subscribe_collection", { path: "notes", subscriptionId: "waiting" }, "waiting");
        await client.waitFor("first frame", f => f.subscriptionId === "held");

        await keys.updateApiKey(key.id, { scopes: ["data:read:docs"] });
        await client.waitFor("refusal of what was held", f => f.subscriptionId === "held" && errorCode(f) === "SCOPE_MISSING");
        const from = client.frames.length;
        release();
        expect(errorCode(await client.waitFor("answer to what waited", f => f.requestId === "waiting" || f.subscriptionId === "waiting", from))).toBe("SCOPE_MISSING");
        await writeNote();
        await pause(700);
        expect(client.frames.slice(from).filter(f => f.type === "collection_update")).toEqual([]);
    }, 30_000);
});

describe("a key that ends", () => {
    it.each([
        ["revoked", async (id: string) => { await keys.revokeApiKey(id); }],
        ["expired", async (id: string) => { await keys.updateApiKey(id, { expires_at: new Date(Date.now() - 1000).toISOString() }); }]
    ])("closes its socket and delivers nothing after it is %s", async (_label, end) => {
        const key = await mintKey(["data:read"]);
        const client = await connect(key.key);
        client.send("subscribe_collection", { path: "notes", subscriptionId: "notes" });
        await client.waitFor("first frame", f => f.subscriptionId === "notes");

        await end(key.id);
        expect(await client.closed).toBe(4001);
        const from = client.frames.length;
        await writeNote();
        await pause(500);
        expect(client.frames.slice(from)).toEqual([]);
        expect(stand.realtime.subscriptions.size).toBe(0);
    });
});

describe("a session that becomes a narrowed one", () => {
    it.each([["one service", false], ["the routed composite", true]])("leaves its channels, its presence with them (%s)", async (_label, routed) => {
        const key = await mintKey(["data:read"]);
        const watcher = await connect("person", { routed });
        watcher.send("join_channel", { channel: "room" });
        const client = await connect("person", { routed });
        client.send("presence_track", { channel: "room", state: { name: "Ada" } });
        await watcher.waitFor("arrival", f => f.type === "presence_diff" && f.channel === "room");

        const seen = watcher.frames.length;
        const from = client.frames.length;
        client.send("AUTHENTICATE", { token: key.key }, "narrow");
        expect(errorCode(await client.waitFor("channel refusal", f => f.channel === "room", from))).toBe("SCOPE_MISSING");
        await watcher.waitFor("departure", f => f.type === "presence_diff" && f.channel === "room", seen);

        const after = client.frames.length;
        watcher.send("broadcast", { channel: "room", event: "said", payload: "hidden" });
        await pause(200);
        expect(client.frames.slice(after).filter(f => f.type === "broadcast")).toEqual([]);
    });

    it("leaves a channel its authorizer admitted while the scopes were going", async () => {
        let scopes: string[] | undefined;
        let admit = () => {};
        let asked = 0;
        stand.realtime.setChannelAuthorizer(() => { asked++; return new Promise<boolean>(resolve => { admit = () => resolve(true); }); });
        try {
            const client = await connect("person", { adapterScopes: () => scopes });
            client.send("join_channel", { channel: "slow" });
            for (let i = 0; asked === 0 && i < 100; i++) await pause(10);
            scopes = ["data:read"];
            await pause(RECHECK_MS * 3);
            admit();
            expect(errorCode(await client.waitFor("channel refusal", f => f.channel === "slow"))).toBe("SCOPE_MISSING");
        } finally {
            stand.realtime.setChannelAuthorizer(undefined);
        }
    });
});
