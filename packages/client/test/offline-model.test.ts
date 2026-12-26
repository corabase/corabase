/**
 * Two tabs or three, one server and whatever goes wrong between them, at random.
 *
 * What has to hold: every write the app made is applied by the server exactly
 * once, in an order that never puts an older value over a newer one, or is
 * reported to the app as refused, for a reason that holds. Once the server is
 * well again, with nobody asking for a sync, nothing is left waiting and each
 * tab shows what the server has.
 *
 * Every write carries a mark of its own (`w12`) and writes its number in the
 * fields it sets, so the rows say which writes reached them and in what order.
 * The model is the same writes made one after the other on a table with no
 * network in front of it.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { busy, connectTabs, offlineWorld, refused } from "./support/offline-world";
import { networkError, type Row } from "./support/offline-fake-server";
import type { OfflineManager } from "../src/offline";
import { IndexedDBOfflineStore, MemoryOfflineStore, type OfflineStore, type PendingMutation } from "../src/offline-store";

const SEEDS = 80;
const NAMED: [seed: number, what: string, options?: PlayOptions][] = [
    [5, "a write made in one tab while the other sends the row's queued one"],
    [2, "a write made online ahead of a queued one"],
    [56, "good edits discarded with a refused one, and a batch's references left behind"],
    [32, "an upsert by a natural key whose answer was lost"],
    [147, "writes left from an earlier visit, on a page that only reads"],
    [698, "a row edited under its new id with edits queued under the old one"],
    [2216, "a refusal nobody was told of, because the tab closed first"],
    [1370, "a write by a row's number ahead of one queued under its first id", { people: true }],
    [1466, "an edit by number of the row a failing create may have made", { people: true, days: true }]
];
const STEPS = 30;
const START = 1_800_000_000_000;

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

type Id = string | number;
type Kind = "create" | "createMany" | "upsert" | "upsertBySlug" | "update" | "updateMany" | "delete" | "deleteMany";

interface Write {
    seq: number;
    kind: Kind;
    tab: number;
    rows: { id: Id | undefined; data?: Row }[];
    by: Person;
    settled: boolean;
    refusal?: Error;
    /** Sent, and in doubt when the server forgot its keys: it may be there twice, or be refused for being there. */
    unsure?: boolean;
    /** Values set, or an upsert by primary key, waiting then: sent again it changes nothing. */
    repeatable?: boolean;
    /** Refused in one request with another write, over what that one contains. */
    alongside?: boolean;
}

/** Statuses that say nothing about a write, so none of them may be the end of a queued one. */
const NOT_A_REFUSAL = new Set([0, 401, 408, 425, 429, 500, 502, 503, 504]);
const crashed = () => new CorabaseApiError("Internal server error", { status: 500, code: "INTERNAL_ERROR" });
/** The database is behind the code: reads are answered, and no write is. */
const behind = () => new CorabaseApiError("Schema drift", { status: 500, code: "DATABASE_SCHEMA_STALE" });
/** A rollback took the table away. */
const rolledBack = () => new CorabaseApiError("Unknown table", { status: 404, code: "TABLE_NOT_FOUND" });
const signInNeeded = () => new CorabaseApiError("Sign in", { status: 401, code: "UNAUTHORIZED" });

/** Who can be at the browser. Nobody signed in is one of them, with a queue like theirs. */
const PEOPLE = ["ann", "bob", undefined] as const;
type Person = typeof PEOPLE[number];

interface PlayOptions {
    tabCount?: number;
    /** Proxies give up on queued writes the server applied. */
    proxies?: boolean;
    /** People sign in and out, tokens are refused, and the server fails over a write now and then. */
    people?: boolean;
    /** Now and then every tab is closed for a day, and the server forgets its keys. */
    days?: boolean;
    /** Bad deploys, in turn: the server fails over everything, over every write, or does not serve the table. Nothing else gets a 500 then. */
    deploys?: boolean;
    /** The database has no time, or no lock, for some of the writes. */
    slow?: boolean;
}

/** A closed tab: whatever it was doing, it does no more of it. */
interface Life { open: boolean }
const never = () => new Promise<never>(() => {});

/** The database both tabs use, with each tab's calls taking a time of their own. */
class SlowStore extends IndexedDBOfflineStore {
    constructor(private readonly disk: MemoryOfflineStore, private readonly life: Life, private readonly pause: () => Promise<void>) {
        super();
    }
    private async slowly<T>(run: () => Promise<T>): Promise<T> {
        await this.pause();
        if (!this.life.open) return never();
        const result = await run();
        await this.pause();
        return this.life.open ? result : never();
    }
    override getCache: OfflineStore["getCache"] = (key) => this.slowly(() => this.disk.getCache(key));
    override setCache: OfflineStore["setCache"] = (key, entry) => this.slowly(() => this.disk.setCache(key, entry));
    override setCacheMany: IndexedDBOfflineStore["setCacheMany"] = (entries) => this.slowly(() => this.disk.setCacheMany(entries));
    override deleteCache: OfflineStore["deleteCache"] = (keys) => this.slowly(() => this.disk.deleteCache(keys));
    override listCache: OfflineStore["listCache"] = (prefix) => this.slowly(() => this.disk.listCache(prefix));
    override listCacheEntries: OfflineStore["listCacheEntries"] = (prefix) => this.slowly(() => this.disk.listCacheEntries(prefix));
    override enqueue: OfflineStore["enqueue"] = (key, mutation) => this.slowly(() => this.disk.enqueue(key, mutation));
    override dequeue: OfflineStore["dequeue"] = (key) => this.slowly(() => this.disk.dequeue(key));
    override listQueue: OfflineStore["listQueue"] = (prefix) => this.slowly(() => this.disk.listQueue(prefix));
    override changeQueue: IndexedDBOfflineStore["changeQueue"] = (prefix, keys, decide, known) =>
        this.slowly(() => this.disk.changeQueue(prefix, keys, decide, known));
}

/** Web Locks: one holder of a name at a time, in the order they asked. A tab that closes lets go of its own. */
class TabLocks {
    /** The tab whose code is asking. */
    asking: Life | undefined;
    private readonly lines = new Map<string, { owner: Life | undefined; start: () => void }[]>();
    private readonly held = new Map<string, { owner: Life | undefined; letGo: () => void }>();

    async request<T>(name: string, run: () => Promise<T>): Promise<T> {
        const owner = this.asking;
        await new Promise<void>((start) => {
            this.lines.set(name, [...this.lines.get(name) ?? [], { owner, start }]);
            this.next(name);
        });
        try {
            return await run();
        } finally {
            if (this.held.get(name)?.owner === owner) this.held.get(name)?.letGo();
        }
    }
    close(owner: Life): void {
        for (const [name, line] of this.lines) this.lines.set(name, line.filter((waiting) => waiting.owner !== owner));
        for (const lock of [...this.held.values()]) if (lock.owner === owner) lock.letGo();
    }
    private next(name: string): void {
        const first = this.held.has(name) ? undefined : this.lines.get(name)?.shift();
        if (!first) return;
        this.held.set(name, { owner: first.owner, letGo: () => { this.held.delete(name); this.next(name); } });
        first.start();
    }
}

const NO_TURN = ["DATABASE_STATEMENT_TIMEOUT", "DATABASE_LOCK_TIMEOUT", "DATABASE_DEADLOCK", "DATABASE_SERIALIZATION_FAILURE"];
/** The database gave up on this one statement. Nothing of it was stored. */
const noTurn = (code: string) => new CorabaseApiError("The database stopped this", { status: 503, code, details: { retryAfter: 1 } });

const marksIn = (value: unknown): number[] =>
    [...JSON.stringify(value ?? null).matchAll(/"w(\d+)"/g)].map((match) => Number(match[1]));

async function play(seed: number, opened: OfflineManager[], options: PlayOptions = {}): Promise<void> {
    const { tabCount = 2, proxies = false, people = false, days = false, deploys = false, slow = false } = options;
    const random = generator(seed);
    const below = (n: number) => Math.floor(random() * n);
    const pick = <T>(from: readonly T[]): T => from[below(from.length)];
    const chance = (p: number) => random() < p;
    jest.spyOn(Math, "random").mockImplementation(random);
    const hex = (digits: number) => Array.from({ length: digits }, () => below(16).toString(16)).join("");
    jest.spyOn(crypto, "randomUUID").mockImplementation(() => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}` as const);
    // A seed's run is the same whichever ran before it, but later: ids made
    // from the clock never go back.
    jest.setSystemTime(START + seed * 86_400_000);

    const serialIds = chance(0.4);
    /** An id the server replaced: it numbers every row itself. */
    const isTemporary = (id: unknown): boolean => serialIds && (typeof id === "string" || Number(id) < 0);
    const replayBatchSize = chance(0.3) ? 5 : 1;
    const world = offlineWorld({ serialIds });
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const pause = () => chance(0.5) ? Promise.resolve() : wait(below(4));
    world.state.gate = () => wait(below(40));
    world.state.answerGate = () => wait(below(40));
    let trouble = 0;
    let badDeploy = false;
    let badDeploys = 0;
    /** The session the browser holds, which its tabs share. */
    let session: Person = people ? pick(PEOPLE) : undefined;
    /** Who the request going out now is sent as. */
    let asking: Person;
    /** Whose token the server refuses, until they sign in again. */
    const lockedOut = new Set<Person>();
    /** Anything sent, or reported, to somebody else than who made it. */
    const crossed: string[] = [];
    world.state.fault = (request) => {
        const madeBy = marksIn(request.data).map((seq) => writes[seq - 1]?.by);
        const row = request.op.startsWith("delete") && [request.id].flat().map((id) => world.rows("posts").get(String(id))).find(Boolean);
        if (row && people) madeBy.push(row.owner as Person);
        const fromQueue = queued.has(String(request.key));
        // A call made online as somebody signs in may go out as them; one that
        // was queued signed out may not.
        if (madeBy.some((person) => person !== asking && (fromQueue || person !== undefined))) crossed.push(`${request.op} ${JSON.stringify(request.data ?? request.id)} as ${asking}`);
        if (badDeploy && badDeploys % 3 === 1) return crashed();
        if (badDeploy && badDeploys % 3 === 0) return rolledBack();
        if (badDeploy && !request.op.startsWith("find")) return behind();
        if (lockedOut.has(asking)) return signInNeeded();
        if (JSON.stringify(request.data ?? null).includes("\"bad\"")) return refused();
        if (slow && trouble > 0 && !request.op.startsWith("find")) {
            // Some writes the database has no turn for until the very end, and
            // now and then none for any.
            const stuck = marksIn(request.data).some((seq) => seq % 4 === 0) || (Date.now() / 60_000) % 10 < 2;
            if (stuck || chance(0.15)) return noTurn(pick(NO_TURN));
        }
        if (!chance(trouble)) return undefined;
        // Applied, with an answer that does not say so. Only for what is sent
        // from the queue: of a write made online the app is told, and decides.
        const given = proxies && request.key !== undefined && queued.has(request.key)
            ? [{ applied: busy(502) }, { applied: busy(504) }]
            : [];
        return pick([busy(429), busy(503), networkError(), "lost" as const, ...given, ...(people && !deploys ? [crashed(), crashed()] : [])]);
    };

    /** The keys of every write that was ever in the queue. */
    const queued = new Set<string>();
    class Disk extends MemoryOfflineStore {
        override async changeQueue<T>(...step: Parameters<typeof MemoryOfflineStore.prototype.changeQueue<T>>): Promise<T> {
            const result = await super.changeQueue<T>(...step);
            for (const { mutationId, sent } of await this.listQueue("")) {
                for (const key of [mutationId, sent?.idempotencyKey, sent?.run]) if (key) queued.add(key);
            }
            return result;
        }
    }
    const disk = new Disk();
    const locks = new TabLocks();
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    const writes: Write[] = [];
    const reportRefused = (error: Error, mutation: PendingMutation, tab: number, reader: Person) => {
        const marks = marksIn(mutation.data ?? mutation.updates);
        // A delete carries no mark: it is told by its rows.
        const ids = mutation.ids ?? [mutation.id];
        const found = marks.length > 0
            ? writes.filter((write) => marks.includes(write.seq))
            : writes.filter((write) => write.kind.startsWith("delete") && write.tab === tab && ids.some((id) => write.rows.some((row) => row.id === id)));
        if (NOT_A_REFUSAL.has(Number((error as { status?: number }).status)) || (error as { code?: string }).code === "TABLE_NOT_FOUND") crossed.push(`given up on over ${error.message}`);
        for (const write of found) {
            if (write.by !== reader) crossed.push(`${write.seq} by ${write.by} reported to ${reader}`);
            write.refusal ??= error;
            write.alongside = found.some((other) => other.rows.some((row) => row.data?.bad));
        }
    };
    const openTab = (index: number) => {
        const life: Life = { open: true };
        const { offline } = world.tab({
            store: new SlowStore(disk, life, pause),
            crossTab: true,
            replayBatchSize,
            // As apps have it where giving up over a 500 is always wrong.
            ...(deploys ? {} : { maxRetries: 10_000 }),
            onSyncError: (error, mutation) => { if (life.open) reportRefused(error, mutation, index, user); }
        });
        opened.push(offline);
        let user = session;
        const become = (person: Person) => {
            user = person;
            offline.setScope(person);
            offline.credentialsChanged();
        };
        const sync = offline.sync.bind(offline);
        offline.sync = () => {
            // Nothing runs in a closed page, so it takes no lock either.
            if (!life.open) return never();
            locks.asking = life;
            try {
                return sync();
            } finally {
                locks.asking = undefined;
            }
        };
        if (people) offline.setScope(user);
        const inner = world.client("posts");
        const alive = <A extends unknown[], T>(call: (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
            if (!life.open) return never();
            try {
                asking = user;
                const answer = await call(...args);
                return life.open ? answer : never();
            } catch (error) {
                if (!life.open) return never();
                throw error;
            }
        };
        const posts = offline.wrap<Row>("posts", {
            ...inner,
            // Row-level security: everybody sees their own.
            find: alive(async (...args: Parameters<typeof inner.find>) => {
                const reader = user;
                const page = await inner.find(...args);
                return people ? { ...page, data: page.data.filter((row) => row.owner === reader) } : page;
            }),
            findById: alive(async (...args: Parameters<typeof inner.findById>) => {
                const reader = user;
                const row = await inner.findById(...args);
                return people && row?.owner !== reader ? undefined : row;
            }),
            create: alive(inner.create),
            createMany: alive(inner.createMany),
            upsert: alive(inner.upsert),
            update: alive(inner.update),
            updateMany: alive(inner.updateMany),
            delete: alive(inner.delete),
            deleteMany: alive(inner.deleteMany)
        });
        return { offline, posts, life, become, who: () => user };
    };
    const tabs = Array.from({ length: tabCount }, (_, index) => openTab(index));

    // ── Making a write ──
    /** Which row an id is or was: a serial row goes by two. */
    const uidOf = new Map<Id, string>();
    const learn = (row: Row | undefined) => {
        if (row && typeof row.uid === "string") uidOf.set(row.id as Id, row.uid);
    };
    const values = (seq: number): Row => ({
        [`w${seq}`]: 1,
        ...Object.fromEntries(["a", "b", "c"].filter(() => chance(0.5)).map((field) => [field, seq])),
        ...(chance(0.12) ? { bad: 1 } : {})
    });
    const busyElsewhere = (tab: number, ids: readonly Id[] | "any") => writes.some((write) =>
        !write.settled && write.tab !== tab
        && (ids === "any" || write.kind === "upsertBySlug" || write.rows.some((row) => row.id === undefined || ids.includes(row.id))));

    let made = 0;
    const make = async (index: number): Promise<Promise<void> | undefined> => {
        const { posts, who } = tabs[index];
        const by = who();
        const own = people ? { owner: by } : {};
        const mine = (name: string) => people ? `${name}-${by ?? "nobody"}` : name;
        // Nothing cached yet and no server to ask: a table with no rows known.
        const known: Row[] = await posts.find().then(({ data }) => data, () => []);
        known.forEach(learn);
        if (who() !== by) return undefined;
        const ids = known.map((row) => row.id as Id);
        const seq = ++made;
        const kind = pick<Kind>(["create", "createMany", "upsert", "upsertBySlug", "update", "update", "update", "updateMany", "delete", "deleteMany"]);
        const fresh = (n: number): Row => ({
            ...values(seq),
            uid: `u${seq}-${n}`,
            ...own,
            ...(ids.length > 0 && chance(0.3) ? { parent: pick(ids) } : {})
        });
        const some = () => [...new Set([pick(ids), pick(ids)])];
        const named = () => mine(pick(["r1", "r2", "r3", "r4"]));
        let rows: Write["rows"];
        let send: () => Promise<unknown>;
        if (kind === "create") {
            const id = !serialIds && chance(0.5) ? named() : undefined;
            const data = fresh(0);
            rows = [{ id, data }];
            send = () => posts.create(data, id);
        } else if (kind === "createMany") {
            const batch = [0, 1].map((n) => ({ ...fresh(n), ...(!serialIds && chance(0.5) ? { id: mine(`r${1 + n + 2 * below(2)}`) } : {}) }) as Row);
            rows = batch.map((data) => ({ id: data.id as Id | undefined, data }));
            send = () => posts.createMany(batch);
        } else if (kind === "upsert") {
            if (serialIds) return undefined;
            const data = { ...fresh(0), id: named() };
            rows = [{ id: data.id, data }];
            send = () => posts.upsert(data);
        } else if (kind === "upsertBySlug") {
            // One row per slug at most, so its name can be the slug's.
            const slug = mine(pick(["s1", "s2"]));
            const data = { ...values(seq), slug, uid: slug, ...own };
            rows = [{ id: undefined, data }];
            send = () => posts.upsert(data, { onConflict: ["slug"] });
        } else {
            if (ids.length === 0) return undefined;
            const targets = kind === "update" || kind === "delete" ? [pick(ids)] : some();
            rows = targets.map((id) => ({ id, ...(kind.startsWith("update") ? { data: values(seq) } : {}) }));
            if (kind === "update") send = () => posts.update(targets[0], rows[0].data ?? {});
            else if (kind === "updateMany") send = () => posts.updateMany(rows.map(({ id, data }) => ({ id: id as Id, data: data ?? {} })));
            else if (kind === "delete") send = () => posts.delete(targets[0]);
            else send = () => posts.deleteMany(targets);
        }
        // Two tabs with requests for one row on the wire at once have no order
        // between them for anything to keep.
        const touched = rows.map((row) => row.id).filter((id) => id !== undefined);
        if (busyElsewhere(index, kind === "upsertBySlug" || touched.length < rows.length ? "any" : touched)) return undefined;
        const write: Write = { seq, kind, tab: index, rows, by, settled: false };
        writes[seq - 1] = write;
        return send().then((answer) => {
            write.settled = true;
            for (const row of Array.isArray(answer) ? answer as Row[] : [answer as Row | undefined]) learn(row);
        }, (error: Error) => {
            write.settled = true;
            write.refusal = error;
        });
    };

    const signIn = async (person: Person) => {
        lockedOut.delete(person);
        session = person;
        // The other tabs hear of it a little later.
        for (const tab of tabs) {
            tab.become(person);
            await jest.advanceTimersByTimeAsync(below(20));
        }
    };
    const closeForADay = async () => {
        for (const tab of tabs) {
            tab.offline.dispose();
            tab.life.open = false;
            locks.close(tab.life);
        }
        for (const op of await disk.listQueue("")) {
            for (const seq of marksIn([op.data, op.updates])) {
                if (op.type.startsWith("update") || (op.upsert && !op.sent)) writes[seq - 1].repeatable = true;
                else if (op.type === "createMany" || op.sent) writes[seq - 1].unsure = true;
            }
        }
        world.forgetKeys();
        jest.setSystemTime(Date.now() + 25 * 60 * 60_000);
        for (let index = 0; index < tabs.length; index++) {
            tabs[index] = openTab(index);
            void tabs[index].posts.find().catch(() => undefined);
        }
    };

    /** Writes the app has begun and not been answered on. */
    let unfinished = 0;

    // ── The run ──
    for (let step = 0; step < STEPS; step++) {
        if (deploys && chance(0.08)) {
            badDeploy = !badDeploy;
            if (badDeploy) badDeploys++;
            continue;
        }
        if (people && chance(0.12)) {
            if (chance(0.3)) lockedOut.add(session);
            else await signIn(pick(PEOPLE));
            continue;
        }
        if (days && chance(0.08) && writes.every((write) => write?.settled ?? true)) {
            await closeForADay();
            continue;
        }
        const index = below(tabCount);
        const tab = tabs[index];
        const roll = random();
        if (roll < 0.62) {
            const making = make(index);
            unfinished++;
            void making.finally(() => { unfinished--; }).catch(() => undefined);
            await jest.advanceTimersByTimeAsync(below(300));
            if (chance(0.6)) {
                let done = false;
                void making.then((sent) => sent).then(() => { done = true; });
                for (let i = 0; i < 100 && !done; i++) await jest.advanceTimersByTimeAsync(20);
            }
        } else if (roll < 0.76) {
            world.state.online = !world.state.online;
        } else if (roll < 0.84) {
            trouble = pick([0, 0, 0.3, 0.6]);
        } else if (roll < 0.9) {
            void tab.offline.api.sync().catch(() => undefined);
        } else if (roll < 0.94 && !writes.some((write) => write.tab === index && !write.settled)) {
            tab.offline.dispose();
            tab.life.open = false;
            locks.close(tab.life);
            tabs[index] = openTab(index);
            // A page reads something when it opens.
            void tabs[index].posts.find().catch(() => undefined);
        } else {
            await jest.advanceTimersByTimeAsync(below(5_000));
        }
    }

    // ── The server is well again, and nobody asks for a sync ──
    world.state.online = true;
    if (badDeploy) await jest.advanceTimersByTimeAsync(30 * 60_000);
    badDeploy = false;
    trouble = 0;
    const waiting = async () => writes.some((write) => !write.settled) || (await disk.listQueue("")).length > 0;
    // What is still being made is queued for its author, who may have left by then.
    for (let i = 0; i < 90 && unfinished > 0; i++) await jest.advanceTimersByTimeAsync(1_000);
    for (const person of people ? PEOPLE : [undefined]) {
        if (people) await signIn(person);
        // With what they were not told of yet.
        const theirs = async () => (await Promise.all(["", "~refused|"].map((area) => disk.listQueue(`${area}${person ?? "anon"}|`)))).flat().length > 0;
        for (let i = 0; i < 90 && (people ? await theirs() : await waiting()); i++) await jest.advanceTimersByTimeAsync(10_000);
    }
    // Long enough for a tab that last found the server gone to try it again.
    await jest.advanceTimersByTimeAsync(90_000);
    const left = await disk.listQueue("");
    expect(crossed).toEqual([]);
    expect({ left, unsettled: writes.filter((write) => !write.settled) }).toEqual({ left: [], unsettled: [] });

    // ── The same writes, with no network in the way ──
    const table = new Map<string, Row>();
    const keyOf = (id: Id): string => String(id).startsWith("r") ? String(id) : uidOf.get(id) ?? `unknown ${id}`;
    const doubtful: string[] = [];
    /** Writes that take a refused one down with them: those merged with it, or made on top of it. */
    const broken = new Set<string>();
    /** Rows whose create was refused, for the writes that name them. */
    const neverMade = new Set<string>();
    /** Rows of writes in doubt when their key was forgotten: there twice, or saved and called refused. */
    const unsure = new Set<string>();
    for (const write of writes.filter(Boolean)) {
        const targets = write.rows.map(({ id, data }) => id === undefined ? String(data?.uid) : keyOf(id));
        if (write.unsure && !write.kind.startsWith("update")) targets.forEach((key) => unsure.add(key));
        if (write.refusal) {
            const creates = write.kind === "create" || write.kind === "createMany";
            const { code } = write.refusal as { code?: string };
            const fair = write.alongside || targets.some((key) => unsure.has(key))
                || write.rows.some(({ data }) => data?.parent !== undefined && unsure.has(keyOf(data.parent as Id)))
                || ((people || deploys) && [401, 500].includes(Number((write.refusal as { status?: number }).status))) || write.rows.some((row) => row.data?.bad)
                || code === "OFFLINE_UPSERT_UNSUPPORTED" || code === "TABLE_NOT_FOUND"
                || targets.some((key) => broken.has(key))
                || write.rows.some(({ data }) => data?.parent !== undefined && neverMade.has(keyOf(data.parent as Id)))
                || (creates ? targets.some((key) => table.has(key)) : targets.some((key) => !table.has(key)))
                || (write.refusal instanceof CorabaseApiError && write.refusal.status === 503)
                || (write.refusal instanceof CorabaseApiError && write.refusal.status === 429);
            if (!fair) doubtful.push(`${write.seq} ${write.kind} ${targets.join()}: ${write.refusal.message}`);
            for (const key of targets) {
                broken.add(key);
                if (!write.kind.startsWith("update") && !write.kind.startsWith("delete")) neverMade.add(key);
            }
            continue;
        }
        write.rows.forEach(({ data }, i) => {
            const key = targets[i];
            if (!write.kind.startsWith("update")) broken.delete(key);
            if (write.kind.startsWith("delete")) table.delete(key);
            else if (!write.kind.startsWith("update") || table.has(key)) table.set(key, { ...table.get(key), ...data });
            else doubtful.push(`${write.seq} ${write.kind} ${key}: the row is not there, and nobody was told`);
        });
    }
    const byKey = (rows: Iterable<Row>) => Object.fromEntries([...rows]
        .map(({ id, parent: _, ...row }): [string, Row] => [String(String(id).startsWith("r") ? id : row.uid), row])
        .filter(([key]) => !unsure.has(key)));
    const expected = Object.fromEntries([...table].filter(([key]) => !unsure.has(key)).map(([key, { id: _, parent: __, ...row }]) => [key, row]));
    expect(byKey(world.rows("posts").values())).toEqual(expected);
    expect(doubtful.filter((line) => ![...unsure].some((key) => line.includes(key)))).toEqual([]);
    // A reference to a row that was numbered later goes by its number.
    for (const row of world.rows("posts").values()) {
        if (isTemporary(row.parent) && table.has(keyOf(row.parent as Id))) throw new Error(`${String(row.uid)} still names ${String(row.parent)}`);
    }
    const times = new Map<number, number>();
    for (const request of world.applied) for (const mark of new Set(marksIn(request.data))) times.set(mark, (times.get(mark) ?? 0) + 1);
    expect([...times].filter(([seq, n]) => n > 1 && !writes[seq - 1].unsure && !writes[seq - 1].repeatable)).toEqual([]);

    for (const tab of tabs) {
        const reading = tab.posts.find();
        await jest.advanceTimersByTimeAsync(1_000);
        const shown = (await reading).data;
        expect(byKey(shown)).toEqual(byKey([...world.rows("posts").values()].filter((row) => !people || row.owner === session)));
        expect(tab.offline.api.status()).toMatchObject({ pending: 0, online: true });
    }
}

describe("two tabs writing through a bad connection", () => {
    let disconnect: () => void;
    beforeEach(() => {
        jest.useFakeTimers({ now: START });
        disconnect = connectTabs();
    });
    afterEach(() => {
        disconnect();
        Reflect.deleteProperty(navigator, "locks");
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    const run = async (seed: number, options?: PlayOptions) => {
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

    it(`lose no write, repeat none and reorder none (${SEEDS} runs)`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) await run(seed);
    }, 600_000);

    it("nor do three, behind a proxy that gives up on writes the server applied (40 runs)", async () => {
        for (let seed = 1; seed <= 40; seed++) await run(seed, { tabCount: 3, proxies: true });
    }, 600_000);

    it("nor do people who sign in and out, with tokens refused and a server that fails (40 runs)", async () => {
        for (let seed = 1; seed <= 40; seed++) await run(seed, { people: true });
    }, 600_000);

    it("nor does a server that fails over everything for a while (40 runs)", async () => {
        for (let seed = 1; seed <= 40; seed++) await run(seed, { people: seed % 2 === 0, deploys: true });
    }, 600_000);

    it("nor does a database that is slow, for some writes or for all (40 runs)", async () => {
        for (let seed = 1; seed <= 40; seed++) await run(seed, { people: seed % 2 === 0, slow: true });
    }, 600_000);

    it("nor do tabs closed for longer than the server keeps its keys (40 runs)", async () => {
        for (let seed = 1; seed <= 40; seed++) await run(seed, { people: seed % 2 === 0, days: true });
    }, 600_000);

    // Each failed on the engine as it was before the fix it is named for. A
    // seed stands for that run only while `play` draws as it does now.
    for (const [seed, what, options] of NAMED) it(`seed ${seed}: ${what}`, () => run(seed, options));
});
