/**
 * Several tables, several tabs and one server, for tests of the order and the
 * number of times the offline queue sends what the user wrote.
 *
 * The server keeps answers under idempotency keys as the real one does: a key
 * seen again with the same request is answered from the record and applied
 * once, with another request it is a 422. A refused write frees its key. One
 * that arrives while the first is still being worked on is a 409 of its own.
 */
import { CorabaseApiError, type WriteOptions } from "@corabase/types";
import { fakeTableClient } from "./fake-table";
import { networkError, type Row } from "./offline-fake-server";
import { OfflineManager, type OfflineConfig } from "../../src/offline";
import { MemoryOfflineStore } from "../../src/offline-store";
import { runLocalQuery } from "../../src/offline-query";

/** One request as it reached the server, or tried to. */
export interface Request {
    table: string;
    op: string;
    id?: unknown;
    data?: unknown;
    key?: string;
    onConflict?: readonly string[];
}

type BulkOptions = { upsert?: boolean; onConflict?: readonly string[] } & WriteOptions;

/**
 * What goes wrong with a request: an error instead of an answer, or `"lost"` —
 * applied, but its answer never arrives — or `applied`: the same, with a proxy
 * that gave up waiting answering in its place.
 */
export type Fault = Error | "lost" | { applied: Error } | undefined;

export interface WorldOptions {
    /** Ids are a serial the server assigns, whatever id a create carries. */
    serialIds?: boolean;
    /** Per table, the columns that must name a row of another table. */
    references?: Record<string, Record<string, string>>;
}

export const refused = (message = "Unknown field") => new CorabaseApiError(message, { status: 400, code: "BAD_REQUEST" });
export const inProgress = () => new CorabaseApiError("Still working on it", { status: 409, code: "IDEMPOTENCY_KEY_IN_PROGRESS" });
export const busy = (status = 429) => new CorabaseApiError("Slow down", { status });

export function offlineWorld(options: WorldOptions = {}) {
    const tables = new Map<string, Map<string, Row>>();
    const requests: Request[] = [];
    const applied: Request[] = [];
    const answers = new Map<string, { request: string; answer: unknown }>();
    const working = new Set<string>();
    const state = {
        online: true,
        fault: undefined as ((request: Request) => Fault) | undefined,
        /** Awaited before a request is applied. */
        gate: undefined as ((request: Request) => Promise<unknown> | undefined) | undefined,
        /** Awaited between applying a request and answering it. */
        answerGate: undefined as ((request: Request) => Promise<unknown> | undefined) | undefined
    };
    let serial = 0;
    const rows = (table: string): Map<string, Row> => {
        let found = tables.get(table);
        if (!found) tables.set(table, found = new Map());
        return found;
    };
    const notFound = () => new CorabaseApiError("Not found", { status: 404, code: "NOT_FOUND" });

    const checkReferences = (table: string, data: Row) => {
        for (const [column, target] of Object.entries(options.references?.[table] ?? {})) {
            const value = data[column];
            if (value !== undefined && value !== null && !rows(target).has(String(value))) {
                throw new CorabaseApiError(`${column} ${String(value)} names no row of ${target}`, { status: 400, code: "23503" });
            }
        }
    };
    const insert = (table: string, data: Row, id: unknown, upsert = false): Row => {
        checkReferences(table, data);
        const wanted = id ?? data.id;
        const assigned = options.serialIds && !(typeof wanted === "number" && wanted > 0) ? ++serial : wanted ?? `srv-${++serial}`;
        const existing = rows(table).get(String(assigned));
        if (existing && !upsert) throw new CorabaseApiError("Duplicate key", { status: 409, code: "23505" });
        const row = { ...(existing ?? {}), ...data, id: assigned };
        rows(table).set(String(assigned), row);
        return row;
    };
    const change = (table: string, id: string | number, data: Row): Row => {
        const existing = rows(table).get(String(id));
        if (!existing) throw notFound();
        checkReferences(table, data);
        const row = { ...existing, ...data, id: existing.id };
        rows(table).set(String(id), row);
        return row;
    };

    const serve = async <T>(request: Request, apply: () => T, write = true): Promise<T> => {
        requests.push(request);
        if (!state.online) throw networkError();
        const fault = state.fault?.(request);
        if (fault instanceof Error) throw fault;
        const claim = write ? request.key : undefined;
        if (claim !== undefined && working.has(claim)) throw inProgress();
        if (claim !== undefined) working.add(claim);
        try {
            return await answerTo(request, apply, write, fault);
        } finally {
            if (claim !== undefined) working.delete(claim);
        }
    };
    const answerTo = async <T>(request: Request, apply: () => T, write: boolean, fault: Exclude<Fault, Error>): Promise<T> => {
        await state.gate?.(request);
        const { key, ...identity } = request;
        const asked = JSON.stringify(identity);
        const stored = write && key !== undefined ? answers.get(key) : undefined;
        if (stored && stored.request !== asked) {
            throw new CorabaseApiError("Key reused", { status: 422, code: "IDEMPOTENCY_KEY_REUSED" });
        }
        const answer = stored ? stored.answer as T : apply();
        if (write && !stored) applied.push(request);
        if (write && key !== undefined && !stored) answers.set(key, { request: asked, answer: structuredClone(answer) });
        if (key !== undefined) working.delete(key);
        await state.answerGate?.(request);
        if (fault === "lost") throw networkError();
        if (fault) throw fault.applied;
        return structuredClone(answer);
    };
    /** A bulk write is one transaction: refused, it leaves nothing behind. */
    const atomically = <T>(table: string, run: () => T): T => {
        const before = new Map(rows(table));
        try {
            return run();
        } catch (error) {
            tables.set(table, before);
            throw error;
        }
    };

    const bulk = (table: string, data: Row[], o: BulkOptions = {}) => serve(
        { table, op: o.upsert ? "upsert" : "createMany", id: data.map((row) => row.id), data, key: o.idempotencyKey, onConflict: o.onConflict },
        () => atomically(table, () => data.map((row) => {
            const [column] = o.onConflict ?? [];
            const held = column === undefined ? undefined : [...rows(table).values()].find((other) => other[column] === row[column]);
            return insert(table, row, held?.id, o.upsert);
        }))
    );

    const client = (table: string) => fakeTableClient<Row>({
        find: (params) => serve({ table, op: "find" }, () => runLocalQuery([...rows(table).values()], params), false),
        findById: (id) => serve({ table, op: "findById", id }, () => rows(table).get(String(id)), false),
        create: (data: Row, id?: string | number, o?: WriteOptions) =>
            serve({ table, op: "create", id: id ?? data.id, data, key: o?.idempotencyKey }, () => insert(table, data, id)),
        createMany: (data: Row[], o?: BulkOptions) => bulk(table, data, o),
        // As the client sends it: a bulk write of one row.
        upsert: (data: Row, o?: BulkOptions) => bulk(table, [data], { ...o, upsert: true }).then(([row]) => row),
        update: (id: string | number, data: Row, o?: WriteOptions) =>
            serve({ table, op: "update", id, data, key: o?.idempotencyKey }, () => change(table, id, data)),
        updateMany: (updates: { id: string | number; data: Row }[], o?: WriteOptions) =>
            serve({ table, op: "updateMany", id: updates.map((u) => u.id), data: updates.map((u) => u.data), key: o?.idempotencyKey },
                () => atomically(table, () => updates.map((u) => change(table, u.id, u.data)))),
        delete: (id: string | number, o?: WriteOptions) =>
            serve({ table, op: "delete", id, key: o?.idempotencyKey }, () => {
                if (!rows(table).delete(String(id))) throw notFound();
            }),
        deleteMany: (ids: (string | number)[], o?: WriteOptions) =>
            serve({ table, op: "deleteMany", id: ids, key: o?.idempotencyKey }, () => {
                if (ids.some((id) => !rows(table).has(String(id)))) throw notFound();
                for (const id of ids) rows(table).delete(String(id));
            })
    } as Parameters<typeof fakeTableClient<Row>>[0], table);

    return {
        state,
        rows,
        requests,
        /** The writes that took effect, in order. */
        applied,
        client,
        /** A day later: a key is kept for so long. */
        forgetKeys: () => answers.clear(),
        /** The writes that went out, as `op table id data`. */
        writes: () => requests
            .filter((r) => r.op !== "find" && r.op !== "findById")
            .map((r) => [r.op, r.table, r.id === undefined ? undefined : String(r.id), r.data === undefined ? undefined : JSON.stringify(r.data)]
                .filter((part) => part !== undefined).join(" ")),
        /** An open tab. Tabs share data by sharing a `store`, with `crossTab: true`. */
        tab: (config: OfflineConfig = {}) => {
            const store = config.store ?? new MemoryOfflineStore();
            const offline = new OfflineManager({ ...config, store }, client);
            return { offline, store, table: (name: string) => offline.wrap(name, client(name)) };
        }
    };
}

/**
 * `BroadcastChannel` between the tabs of this process, delivering a microtask
 * later. Returns what puts the old one back.
 */
export function connectTabs(): () => void {
    const open = new Set<TabChannel>();
    class TabChannel {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        constructor(readonly name: string) { open.add(this); }
        postMessage(data: unknown): void {
            for (const other of open) {
                if (other === this || other.name !== this.name) continue;
                const copy: unknown = structuredClone(data);
                queueMicrotask(() => { if (open.has(other)) other.onmessage?.({ data: copy }); });
            }
        }
        close(): void { open.delete(this); }
    }
    const before = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");
    Object.defineProperty(globalThis, "BroadcastChannel", { value: TabChannel, configurable: true, writable: true });
    return () => {
        if (before) Object.defineProperty(globalThis, "BroadcastChannel", before);
        else Reflect.deleteProperty(globalThis, "BroadcastChannel");
    };
}

export type OfflineWorld = ReturnType<typeof offlineWorld>;
