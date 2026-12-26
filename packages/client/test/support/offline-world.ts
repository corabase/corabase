/**
 * Several tables, several tabs and one server, for tests of the order and the
 * number of times the offline queue sends what the user wrote.
 *
 * The server keeps answers under idempotency keys as the real one does: a key
 * seen again with the same request is answered from the record and applied
 * once, with another request it is a 422. A refused write frees its key. One
 * that arrives while the first is still being worked on is a 409 of its own.
 */
import { CorabaseApiError, type FindParams, type WriteOptions } from "@corabase/types";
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
    /**
     * Ids are an `integer` identity, `generatedByDefaultAsIdentity()`: the
     * server numbers a row that comes without one, and takes an id that is
     * sent as the row's own. One it cannot hold is refused, as Postgres does.
     */
    serialIds?: boolean;
    /** Errors quote the value, as a server outside production words them. */
    verbose?: boolean;
    /** Per table, the columns that must name a row of another table. */
    references?: Record<string, Record<string, string>>;
    /** Per table, the columns a new row answers as `null` unless it says otherwise, as Postgres does. */
    columns?: Record<string, string[]>;
    /** Tables a caller may add rows to and not read, as a contact form's: a row is created only by who does not ask for it back. */
    insertOnly?: string[];
}

const MAX_INTEGER = 2_147_483_647;
const valuesIn = (value: unknown): unknown[] =>
    value !== null && typeof value === "object" ? Object.values(value).flatMap(valuesIn) : [value];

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
    /** Numbered by whoever wrote the row, which moves no sequence on. */
    const byHand = new Set<string>();
    const rows = (table: string): Map<string, Row> => {
        let found = tables.get(table);
        if (!found) tables.set(table, found = new Map());
        return found;
    };
    const notFound = () => new CorabaseApiError("Not found", { status: 404, code: "NOT_FOUND" });
    const tooBig = (value: unknown) => typeof value === "number" && Math.abs(value) > MAX_INTEGER;
    /** An id an `integer` column cannot be compared with, where one is asked for. */
    const comparable = (...ids: unknown[]) => {
        const bad = options.serialIds ? ids.find(tooBig) : undefined;
        if (bad !== undefined) throw new CorabaseApiError(`"${String(bad)}" is out of range for integer.`, { status: 400, code: "INVALID_FILTER_VALUE" });
    };
    const badValue = (table: string, code: string, what: string, said: string) =>
        new CorabaseApiError(`${what} in "${table}"${options.verbose ? `: ${said}` : ""}.`, { status: 400, code });
    /** The id a row is stored under: the one it came with, or the next in line. */
    const idFor = (table: string, wanted: unknown): unknown => {
        if (wanted === undefined || wanted === null) {
            if (!options.serialIds) return `srv-${++serial}`;
            do serial++; while (rows(table).has(String(serial)) && !byHand.has(`${table}|${serial}`));
            return serial;
        }
        if (!options.serialIds) return wanted;
        if (!/^-?\d+$/.test(String(wanted))) throw badValue(table, "PG_22P02", "Invalid data format", `invalid input syntax for type integer: "${String(wanted)}"`);
        if (tooBig(Number(wanted))) throw badValue(table, "PG_22003", "Numeric value out of range for column \"unknown\"", `value "${String(wanted)}" is out of range for type integer`);
        byHand.add(`${table}|${String(wanted)}`);
        return Number(wanted);
    };

    const checkReferences = (table: string, data: Row) => {
        if (options.serialIds && Object.entries(data).some(([key, value]) => key !== "id" && tooBig(value))) {
            throw badValue(table, "PG_22003", "Numeric value out of range for column \"unknown\"", "value out of range for type integer");
        }
        for (const [column, target] of Object.entries(options.references?.[table] ?? {})) {
            const value = data[column];
            if (value !== undefined && value !== null && !rows(target).has(String(value))) {
                throw new CorabaseApiError(`${column} ${String(value)} names no row of ${target}`, { status: 400, code: "PG_23503" });
            }
        }
    };
    const insert = (table: string, data: Row, id: unknown, upsert = false): Row => {
        // An id that is none of the column's is refused before any key is looked up.
        const assigned = idFor(table, id ?? data.id);
        checkReferences(table, data);
        const existing = rows(table).get(String(assigned));
        if (existing && !upsert) throw new CorabaseApiError("Duplicate key", { status: 409, code: "PG_23505" });
        const unset = Object.fromEntries((options.columns?.[table] ?? []).map((column) => [column, null]));
        const row = { ...(existing ?? unset), ...data, id: assigned };
        rows(table).set(String(assigned), row);
        return row;
    };
    const change = (table: string, id: string | number, data: Row): Row => {
        comparable(id);
        const existing = rows(table).get(String(id));
        if (!existing) throw notFound();
        if (data.id !== undefined && String(data.id) !== String(id)) {
            throw new CorabaseApiError(`'id' is the key of '${table}', and an update cannot change it`, { status: 400, code: "KEY_IMMUTABLE" });
        }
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

    const matching = (table: string, { where, logical }: FindParams): (string | number)[] =>
        runLocalQuery([...rows(table).values()], { where, logical, limit: rows(table).size }).data.map((row) => row.id as string | number);

    const denied = () => new CorabaseApiError("new row violates row-level security policy", { status: 403, code: "WRITE_DENIED" });
    const insertOnlyClient = (table: string) => fakeTableClient<Row>({
        find: (params) => serve({ table, op: "find" }, () => runLocalQuery<Row>([], params), false),
        findById: (id) => serve({ table, op: "findById", id }, () => undefined, false),
        create: (data: Row, id?: string | number, o?: WriteOptions) =>
            serve<Row | undefined>({ table, op: "create", id: id ?? data.id, data, key: o?.idempotencyKey }, () => {
                if (o?.returning !== false) throw denied();
                insert(table, data, id);
                return undefined;
            }),
        createMany: (data: Row[], o?: BulkOptions) =>
            serve({ table, op: "createMany", id: data.map((row) => row.id), data, key: o?.idempotencyKey }, () => {
                if (o?.returning !== false) throw denied();
                atomically(table, () => data.map((row) => insert(table, row, undefined)));
                return [];
            })
    } as Parameters<typeof fakeTableClient<Row>>[0], table);

    const client = (table: string) => options.insertOnly?.includes(table) ? insertOnlyClient(table) : fakeTableClient<Row>({
        find: (params) => serve({ table, op: "find" }, () => {
            comparable(...valuesIn(params?.where));
            return runLocalQuery([...rows(table).values()], params);
        }, false),
        count: (params) => serve({ table, op: "count" }, () => runLocalQuery([...rows(table).values()], { where: params?.where, logical: params?.logical }).meta.total ?? 0, false),
        findById: (id) => serve({ table, op: "findById", id }, () => {
            comparable(id);
            return rows(table).get(String(id));
        }, false),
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
                comparable(id);
                if (!rows(table).delete(String(id))) throw notFound();
            }),
        deleteMany: (ids: (string | number)[], o?: WriteOptions) =>
            serve({ table, op: "deleteMany", id: ids, key: o?.idempotencyKey }, () => {
                comparable(...ids);
                // The second time a row is named, it is gone.
                if (ids.some((id) => !rows(table).has(String(id))) || new Set(ids.map(String)).size < ids.length) throw notFound();
                for (const id of ids) rows(table).delete(String(id));
            }),
        updateWhere: (query: FindParams, data: Row, o?: WriteOptions) =>
            serve({ table, op: "updateWhere", id: matching(table, query), data, key: o?.idempotencyKey },
                () => matching(table, query).map((id) => change(table, id, data))),
        deleteWhere: (query: FindParams, o?: WriteOptions) =>
            serve({ table, op: "deleteWhere", id: matching(table, query), key: o?.idempotencyKey }, () => {
                const ids = matching(table, query);
                for (const id of ids) rows(table).delete(String(id));
                return ids.length;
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
            .filter((r) => r.op !== "find" && r.op !== "findById" && r.op !== "count")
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
            if (!open.has(this)) throw new DOMException("Channel is closed", "InvalidStateError");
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
