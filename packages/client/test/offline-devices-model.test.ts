/**
 * Two devices, three tables that name each other's rows, live lists, a small
 * local database and a browser that now and then does not read or write it, at
 * random; of one person, or of two who sign in and out of both.
 * `offline-model.test.ts` has the servers that fail; this has what that one
 * leaves out.
 *
 * What has to hold: a write the app was told is saved reaches the server once,
 * or is reported as refused for a reason that holds; two writes of one device to
 * one row are applied in the order they were made; and when all is well again,
 * with nobody asking, nothing is left waiting, every live list shows what the
 * server has and every reference names a row by the id the server gave it.
 * Nobody ever sees, sends or is told of what somebody else wrote.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { FilteredWriteParams, FindParams, FindResult } from "@corabase/types";
import { busy, connectTabs, offlineWorld, refused, type Request } from "./support/offline-world";
import { networkError, type Row } from "./support/offline-fake-server";
import type { LiveResult, OfflineManager } from "../src/offline";
import { MemoryOfflineStore, type OfflineStore } from "../src/offline-store";
import { runLocalQuery } from "../src/offline-query";

const START = 1_800_000_000_000;
const STEPS = 45;
const TABLES = ["authors", "tags", "posts"] as const;
type Table = typeof TABLES[number];
type Id = string | number;

interface PlayOptions {
    /** The browser fails to read or write its database now and then. */
    flaky?: boolean;
    /** The device's clock is set forward and back. */
    clocks?: boolean;
    /** Few rows and queries fit the local database. */
    small?: boolean;
    /** Two people share the devices, each with rows only they may see; now and then nobody is signed in. */
    people?: boolean;
}

/** Whose rows are asked for: one of the two, or nobody signed in, who has none. */
type Person = 0 | 1 | undefined;

interface Write {
    seq: number;
    device: number;
    tab: number;
    person: Person;
    table: Table;
    kind: string;
    /** The ids it is for, and those its values name. */
    ids: Id[];
    names: Id[];
    bad: boolean;
    outcome?: "saved" | Error;
    /** Refused after it was saved here. */
    refusal?: Error;
}

/** mulberry32: a small generator, so a seed names one run. */
function generator(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const marksIn = (value: unknown): number[] =>
    [...new Set([...JSON.stringify(value ?? null).matchAll(/"w(\d+)"/g)].map((match) => Number(match[1])))];

/** What a row has of its own, so that an older version of it differs in a column both carry. */
const COLUMNS: Record<Table, string[]> = { posts: ["a", "b", "author", "tags"], authors: ["a", "b"], tags: ["a", "b"] };

const LISTS: { table: Table; params?: FindParams<Row> }[] = [
    { table: "posts" },
    { table: "posts", params: { where: { a: [">=", 1] }, orderBy: ["a", "desc"], limit: 4 } },
    { table: "authors", params: { orderBy: ["a", "asc"], limit: 3 } },
    { table: "tags" }
];

async function play(seed: number, opened: OfflineManager[], { flaky = false, clocks = false, small = false, people = false }: PlayOptions): Promise<void> {
    const random = generator(seed);
    const below = (n: number) => Math.floor(random() * n);
    const pick = <T>(from: readonly T[]): T => from[below(from.length)];
    const chance = (p: number) => random() < p;
    jest.spyOn(Math, "random").mockImplementation(random);
    const hex = (digits: number) => Array.from({ length: digits }, () => below(16).toString(16)).join("");
    jest.spyOn(crypto, "randomUUID").mockImplementation(() => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` as const);
    // Not centuries ahead: a temporary number holds the time, and has to stay a safe integer.
    jest.setSystemTime(START + (seed % 1_000) * 30 * 86_400_000);

    const serialIds = chance(0.5);
    // Each person's rows, by the same ids: what the server's rules leave of it for them.
    const worlds = (people ? [0, 1, 2] : [0]).map(() => offlineWorld({ serialIds, references: { posts: { author: "authors" } }, columns: COLUMNS }));
    const worldFor = (person: Person) => worlds[person ?? 2];
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let trouble = 0;
    let badReads = 0;
    const online = [true, true];
    for (const { state } of worlds) state.gate = state.answerGate = () => wait(below(40));

    // ── Realtime: after a write, every socket is sent its query again ──
    const sockets = new Set<{ device: number; send: () => void }>();
    const announce = () => { for (const socket of sockets) socket.send(); };
    for (const world of worlds) {
        const applied = world.applied.push.bind(world.applied);
        world.applied.push = (...requests: Request[]) => {
            setTimeout(announce, below(30));
            return applied(...requests);
        };
    }

    // ── The devices ──
    class Disk extends MemoryOfflineStore {
        /** There is no room: nothing more is stored, but what is there can be read and removed. */
        full = false;
        private room(): void {
            if (this.full) throw new DOMException("full", "QuotaExceededError");
        }
        private read(): void {
            if (chance(badReads)) throw new DOMException("lost", "UnknownError");
        }
        override setCache: OfflineStore["setCache"] = async (key, entry) => { this.room(); return super.setCache(key, entry); };
        override setCacheMany: MemoryOfflineStore["setCacheMany"] = async (entries) => { this.room(); return super.setCacheMany(entries); };
        override listCacheEntries: MemoryOfflineStore["listCacheEntries"] = async (prefix) => { this.read(); return super.listCacheEntries(prefix); };
        override listQueue: OfflineStore["listQueue"] = async (prefix) => { this.read(); return super.listQueue(prefix); };
        override changeQueue: MemoryOfflineStore["changeQueue"] = async (prefix, keys, decide, known) => {
            this.read();
            return super.changeQueue(prefix, keys, (entries) => {
                const step = decide(entries);
                if (step.put?.length) this.room();
                return step;
            }, known);
        };
    }
    const disks = [new Disk(), new Disk()];
    const writes: Write[] = [];
    const wrong: string[] = [];

    /** Nothing that `person` is shown, sends or is told of was written by another. */
    const isTheirs = (person: Person, what: string, value: unknown) => {
        const others = marksIn(value).filter((seq) => writes[seq - 1].person !== person);
        if (others.length > 0) wrong.push(`${what} ${person ?? "nobody"}: ${others.join(", ")} of ${writes[others[0] - 1].person}`);
    };
    const signedIn: Person[] = [0, 0];

    const openTab = (device: number, tab: number) => {
        const life: { open: boolean; person: Person } = { open: true, person: signedIn[device] };
        const never = () => new Promise<never>(() => {});
        const { offline } = worlds[0].tab({
            store: disks[device],
            crossTab: device === 0,
            maxRetries: 10_000,
            ...(small ? { maxCachedRowsPerTable: 3, maxCachedQueriesPerTable: 2 } : {}),
            onSyncError: (error, mutation) => {
                const marks = marksIn([mutation.data, mutation.updates]);
                isTheirs(life.person, "told", marks.map((seq) => ({ [`w${seq}`]: 1 })));
                const ids = (mutation.ids ?? [mutation.id]).map(String);
                for (const write of writes) {
                    if (marks.length > 0 ? !marks.includes(write.seq)
                        : write.device !== device || write.table !== mutation.collection || !write.kind.startsWith("delete") || !write.ids.some((id) => ids.includes(String(id)))) continue;
                    if (write.person === life.person) write.refusal ??= error;
                }
            }
        });
        opened.push(offline);
        if (people) offline.setScope(life.person === undefined ? undefined : `person${life.person}`);
        const table = (name: Table) => {
            const clients = worlds.map((world) => world.client(name));
            const inner = clients[0];
            // With the credentials of whoever is signed in when it is sent.
            const call = <A extends unknown[], T>(pickRun: (client: typeof inner) => (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
                if (!life.open) return never();
                if (!online[device]) throw networkError();
                try {
                    if (people) isTheirs(life.person, "sent as", args);
                    const answer = await pickRun(clients[people ? life.person ?? 2 : 0])(...args);
                    if (!online[device]) throw networkError();
                    return life.open ? answer : never();
                } catch (error) {
                    if (!life.open) return never();
                    throw error;
                }
            };
            return offline.wrap<Row>(name, {
                ...inner,
                find: call((client) => client.find), findById: call((client) => client.findById), count: call((client) => client.count),
                create: call((client) => client.create), createMany: call((client) => client.createMany), upsert: call((client) => client.upsert),
                update: call((client) => client.update), updateMany: call((client) => client.updateMany), updateWhere: call((client) => client.updateWhere),
                delete: call((client) => client.delete), deleteMany: call((client) => client.deleteMany), deleteWhere: call((client) => client.deleteWhere),
                listen: (params, onUpdate) => {
                    // One socket delivers in order.
                    let line = Promise.resolve();
                    const socket = {
                        device,
                        send: () => {
                            if (!online[device] || !life.open) return;
                            const { person } = life;
                            const page: FindResult<Row> = structuredClone(runLocalQuery([...worldFor(people ? person : 0).rows(name).values()], params));
                            // Another person's sign-in opens another socket.
                            line = line.then(() => wait(below(30))).then(() => { if (online[device] && life.open && life.person === person && sockets.has(socket)) onUpdate(page); });
                        }
                    };
                    sockets.add(socket);
                    socket.send();
                    return () => { sockets.delete(socket); };
                }
            });
        };
        const tables = { authors: table("authors"), tags: table("tags"), posts: table("posts") };
        const seen = LISTS.map((): LiveResult<Row> | undefined => undefined);
        LISTS.forEach((list, i) => tables[list.table].observe!(list.params, (result) => {
            seen[i] = result;
            isTheirs(life.person, "shown to", result.data);
        }, () => undefined));
        return { offline, tables, life, seen, device, tab };
    };
    const tabs = [openTab(0, 0), openTab(0, 1), openTab(1, 0)];

    /** Somebody else is signed in, or nobody: each tab of the device hears of it in its own time. */
    const signIn = async (device: number, person: Person): Promise<void> => {
        signedIn[device] = person;
        for (const { life, offline, device: at } of tabs) {
            if (at !== device || life.person === person) continue;
            await jest.advanceTimersByTimeAsync(below(100));
            life.person = person;
            offline.setScope(person === undefined ? undefined : `person${person}`);
            for (const socket of sockets) if (socket.device === device) socket.send();
        }
    };

    // ── Making a write ──
    const make = async (index: number): Promise<void> => {
        const { tables, device, tab, life } = tabs[index];
        const { person } = life;
        if (people && person === undefined) return;
        const table = pick(["posts", "posts", "posts", "authors", "tags"] as const);
        const rowsOf = async (name: Table) => (await tables[name].find().then(({ data }) => data, () => [])).map((row) => row.id as Id);
        const [ids, authors, tags] = [await rowsOf(table), await rowsOf("authors"), await rowsOf("tags")];
        if (!life.open || life.person !== person) return;
        const seq = writes.length + 1;
        const names: Id[] = [];
        const bad = chance(0.08);
        const values = (): Row => ({
            [`w${seq}`]: 1,
            ...Object.fromEntries(["a", "b"].filter(() => chance(0.6)).map((field) => [field, seq])),
            ...(bad ? { bad: 1 } : {})
        });
        const full = (): Row => {
            const row = values();
            if (table !== "posts") return row;
            if (authors.length > 0 && chance(0.7)) names.push((row.author = pick(authors)) as Id);
            if (tags.length > 0 && chance(0.5)) names.push(...(row.tags = [...new Set([pick(tags), pick(tags)])]) as Id[]);
            return row;
        };
        const client = tables[table];
        const kind = pick(["create", "create", "createMany", "update", "update", "update", "updateMany", "delete", "deleteMany", "upsert", "updateWhere", "deleteWhere"]);
        const targets = ids.length === 0 ? [] : [...new Set([pick(ids), pick(ids)])];
        const write: Write = { seq, device, tab, person, table, kind, ids: [], names, bad };
        let send: () => Promise<unknown>;
        if (kind === "create") {
            const data = full();
            send = () => client.create(data);
        } else if (kind === "createMany") {
            const batch = [full(), full()];
            send = () => client.createMany(batch);
        } else if (kind === "upsert") {
            if (serialIds) return;
            const data = { ...full(), id: `u${1 + below(3)}` };
            write.ids = [data.id];
            send = () => client.upsert(data);
        } else if (kind === "updateWhere" || kind === "deleteWhere") {
            const query: FilteredWriteParams<Row> = { where: { a: ["==", below(seq)] } };
            const data = { [`w${seq}`]: 1, b: seq };
            send = () => kind === "updateWhere" ? client.updateWhere(query, data) : client.deleteWhere(query);
        } else {
            if (targets.length === 0) return;
            write.ids = kind.endsWith("Many") ? targets : [targets[0]];
            const data = write.ids.map(() => table === "posts" && chance(0.3) ? full() : values());
            if (kind === "update") send = () => client.update(targets[0], data[0]);
            else if (kind === "updateMany") send = () => client.updateMany(targets.map((id, i) => ({ id, data: data[i] })));
            else if (kind === "delete") send = () => client.delete(targets[0]);
            else send = () => client.deleteMany(targets);
        }
        // Two tabs with requests for one row on the wire at once have no order between them.
        if (writes.some((other) => !other.outcome && other.device === device && other.tab !== tab)) return;
        writes.push(write);
        await send().then((answer) => {
            write.outcome = "saved";
            // By the id it has here, a create's own temporary one too.
            for (const row of [answer].flat() as (Row | undefined)[]) if (row?.id !== undefined) write.ids.push(row.id as Id);
        }, (error: Error) => { write.outcome = error; });
    };

    for (const { state } of worlds) state.fault = (request) => {
        if (JSON.stringify(request.data ?? null).includes("\"bad\"")) return refused();
        return chance(trouble) ? pick([busy(429), busy(503), networkError(), "lost" as const]) : undefined;
    };

    // ── The run ──
    for (let step = 0; step < STEPS; step++) {
        const index = below(tabs.length);
        const roll = random();
        if (roll < 0.6) {
            let done = false;
            void make(index).finally(() => { done = true; });
            await jest.advanceTimersByTimeAsync(below(200));
            if (chance(0.7)) for (let i = 0; i < 100 && !done; i++) await jest.advanceTimersByTimeAsync(20);
        } else if (roll < 0.74) {
            const device = below(2);
            online[device] = !online[device];
            if (online[device]) for (const socket of sockets) if (socket.device === device) socket.send();
        } else if (roll < 0.8) trouble = pick([0, 0, 0.3, 0.6]);
        else if (roll < 0.86 && flaky) [badReads, disks[below(2)].full] = [pick([0, 0, 0.1, 0.3]), chance(0.5)];
        else if (roll < 0.89 && clocks) jest.setSystemTime(Date.now() + pick([-3, -1, 1, 3]) * pick([60_000, 3_600_000, 86_400_000]));
        else if (roll < 0.94) {
            const { offline, life, device, tab } = tabs[index];
            if (writes.some((write) => !write.outcome && write.device === device && write.tab === tab)) continue;
            offline.dispose();
            life.open = false;
            tabs[index] = openTab(device, tab);
        } else if (people && roll < 0.98) await signIn(below(2), pick([0, 1, undefined]));
        else await jest.advanceTimersByTimeAsync(below(20_000));
        if (people) for (const { offline, life } of tabs) {
            const { person } = life;
            void offline.api.pending().then((pending) => { if (life.person === person) isTheirs(person, "pending for", pending); }, () => undefined);
        }
    }

    // ── All is well again, and nobody asks for anything ──
    trouble = badReads = 0;
    for (const disk of disks) disk.full = false;
    online.fill(true);
    for (const person of people ? [0, 1] as const : [0] as const) {
        const world = worldFor(person);
        if (people) for (const device of [0, 1]) await signIn(device, person);
        announce();
        const queues = async () => (await Promise.all(disks.map((disk) => disk.listQueue(people ? `person${person}|` : "")))).flat();
        for (let i = 0; i < 120 && (writes.some((write) => write.person === person && !write.outcome) || (await queues()).length > 0); i++) await jest.advanceTimersByTimeAsync(10_000);
        await jest.advanceTimersByTimeAsync(120_000);
        const made = writes.filter((write) => write.person === person);
        expect({ left: await queues(), unanswered: made.filter((write) => !write.outcome) }).toEqual({ left: [], unanswered: [] });

        // ── Every write once, or refused with reason, and in order ──
        const times = new Map<number, number>();
        const last = new Map<string, number>();
        for (const { table, id, op, data } of world.applied) {
            const marks = marksIn(data);
            for (const seq of marks) times.set(seq, (times.get(seq) ?? 0) + 1);
            if (op !== "update" && op !== "updateMany") continue;
            const rows = [id].flat();
            rows.forEach((row, i) => {
                for (const seq of marksIn(Array.isArray(data) ? data[i] : data)) {
                    const key = `${writes[seq - 1].device} ${table} ${String(row)}`;
                    if (seq < (last.get(key) ?? 0)) wrong.push(`${seq} applied to ${key} after ${last.get(key)}`);
                    last.set(key, Math.max(seq, last.get(key) ?? 0));
                }
            });
        }
        // A delete carries no mark. One made of several rows may be sent row by row.
        const deletes = world.applied.filter(({ op }) => op.startsWith("delete")).length;
        const asked = made.filter(({ kind }) => kind.startsWith("delete")).reduce((sum, { ids }) => sum + Math.max(1, ids.length), 0);
        if (deletes > asked) wrong.push(`${deletes} deletes applied, of ${asked} asked for`);
        /** Rows deleted, or that a refused write was for, by any id: a reason to refuse what names them. */
        const lost = new Set(made.filter((write) => write.kind.startsWith("delete") || write.refusal || write.outcome !== "saved").flatMap((write) => write.ids.map(String)));
        // By the server's id as well.
        for (const { op, id } of world.applied) if (op.startsWith("delete")) for (const gone of [id].flat()) lost.add(String(gone));
        const anyRefusedCreate = made.some((write) => (write.refusal || write.outcome !== "saved") && /^(create|upsert)/.test(write.kind));
        const filteredDelete = made.some((write) => write.kind === "deleteWhere");
        for (const { seq, kind, ids, names, bad, outcome, refusal } of made) {
            const error = refusal ?? (outcome === "saved" ? undefined : outcome);
            const count = times.get(seq) ?? 0;
            if (count > 1) wrong.push(`${seq} ${kind} applied ${count} times`);
            if (!error && count === 0 && !kind.startsWith("delete") && kind !== "updateWhere"
                // Made and deleted before the server heard of it.
                && !ids.some((id) => lost.has(String(id)))) wrong.push(`${seq} ${kind} never applied, and nobody was told`);
            // Of a bulk write the server refuses, the rows it takes are sent on their own.
            if (refusal && !bad && count > 0 && !kind.endsWith("Many")) wrong.push(`${seq} ${kind} applied and called refused: ${refusal.message}`);
            if (refusal && !bad && !anyRefusedCreate && !filteredDelete && ![...ids, ...names].some((id) => lost.has(String(id)))) wrong.push(`${seq} ${kind} refused for no reason: ${refusal.message}`);
        }
        expect(wrong).toEqual([]);

        // ── What the screens show ──
        const known = (table: Table, id: unknown) => world.rows(table).has(String(id));
        for (const row of world.rows("posts").values()) {
            if (serialIds && [row.author, ...(Array.isArray(row.tags) ? row.tags : [])].some((id) => typeof id === "string" || Number(id) < 0)) throw new Error(`a temporary id stayed in ${JSON.stringify(row)}`);
            if (row.author !== undefined && row.author !== null && !known("authors", row.author) && !lost.has(String(row.author)) && !filteredDelete) throw new Error(`no author ${String(row.author)}`);
        }
        for (const { offline, seen, device, tab, tables } of tabs) {
            const where = `device ${device} tab ${tab}`;
            expect({ where, status: offline.api.status(), pending: await offline.api.pending() }).toMatchObject({ status: { pending: 0, online: true }, pending: [] });
            for (const [i, { table, params }] of LISTS.entries()) {
                const right = runLocalQuery([...world.rows(table).values()], params);
                const shown = seen[i];
                const order = (rows: Row[] = []) => params?.orderBy ? rows : [...rows].sort((a, b) => String(a.id) < String(b.id) ? -1 : 1);
                expect({ where, table, params, data: order(shown?.data), total: shown?.meta.total }).toEqual({ where, table, params, data: order(right.data), total: right.meta.total });
            }
            // The same without the server, from what is held.
            online[device] = false;
            for (const { table, params } of LISTS) {
                const reading = tables[table].find(params);
                await jest.advanceTimersByTimeAsync(500);
                const right = runLocalQuery([...world.rows(table).values()], params);
                expect({ offline: where, table, params, ids: (await reading).data.map((row) => String(row.id)).sort() }).toEqual({ offline: where, table, params, ids: right.data.map((row) => String(row.id)).sort() });
            }
            online[device] = true;
        }
    }
    expect(wrong).toEqual([]);
}

describe("two devices and three tables", () => {
    let disconnect: () => void;
    beforeEach(() => {
        jest.useFakeTimers({ now: START });
        disconnect = connectTabs();
    });
    afterEach(() => {
        disconnect();
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    const run = async (seed: number, options: PlayOptions = {}) => {
        const opened: OfflineManager[] = [];
        try {
            await play(seed, opened, options);
        } catch (error) {
            throw new Error(`seed ${seed}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        } finally {
            for (const offline of opened) offline.dispose();
            jest.clearAllTimers();
        }
    };
    const SEEDS = 30;

    it(`end with the same rows (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed);
    }, 600_000);

    it(`also where little fits the local database (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed, { small: true });
    }, 600_000);

    it(`also where the browser fails to read and write it (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed, { flaky: true });
    }, 600_000);

    it(`also where the clock jumps (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed, { clocks: true });
    }, 600_000);

    it(`and nobody has what is another's, where two people share both (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed, { people: true });
    }, 600_000);

    it(`nor where the clock jumps and the browser fails to read and write (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed, { people: true, flaky: true, clocks: true, small: true });
    }, 600_000);
});
