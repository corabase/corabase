import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { MemoryOfflineStore, type PendingMutation } from "../src/offline-store";
import { createCookieBrowser, deferred, flush } from "./support/cookie-browser";

/**
 * Two tabs, one cookie. In cookie mode the refresh token is the browser's, so
 * when one tab signs out and another account signs in there, every other tab
 * refreshes into that account. What those tabs had asked for as the first
 * account must not be sent again as the second.
 */

const MINUTE = 60_000;
let b: ReturnType<typeof createCookieBrowser>;

beforeEach(() => {
    b = createCookieBrowser();
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
    b.close();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/** Tab A holding Alice, whose session another tab has ended and replaced with Bob's. */
async function aliceThenBobElsewhere(options: Parameters<typeof b.load>[0] = {}) {
    const tab = await b.load(options);
    await tab.auth.signInWithEmail("alice@x.test", "p");
    const other = await b.load();
    await other.auth.signOut();
    await other.auth.signInWithEmail("bob@x.test", "p");
    b.browser.data.length = 0;
    const events: string[] = [];
    tab.auth.onAuthStateChange((event, session) => { events.push(`${event}:${session?.user.uid}`); });
    return { tab, events };
}

/** Make the access token this tab holds one it knows has expired. */
function expireHeldToken() {
    const now = Date.now();
    jest.spyOn(Date, "now").mockReturnValue(now + 61 * MINUTE);
}

describe("a tab whose browser has since signed in as somebody else", () => {
    it("does not send a refused write again as the new account", async () => {
        const { tab, events } = await aliceThenBobElsewhere();

        await expect(tab.data.table("notes").create({ text: "alice's" })).rejects.toMatchObject({ status: 401, code: "SESSION_REVOKED" });

        expect(b.browser.data).toEqual(["POST /data/notes as alice"]);
        expect(tab.auth.getSession()?.user.uid).toBe("bob");
        expect(events).toEqual(["SIGNED_IN:bob"]);
    });

    it("nor a second write refused after the switch had happened", async () => {
        const { tab } = await aliceThenBobElsewhere();
        const slow = deferred();
        b.browser.gates.set("/data/slow", slow.promise);

        const second = tab.data.table("slow").create({ text: "alice's too" }).catch((e: unknown) => e);
        await expect(tab.data.table("notes").create({ text: "alice's" })).rejects.toMatchObject({ status: 401 });
        slow.resolve();

        expect(await second).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
        expect(b.browser.data).toEqual(["POST /data/slow as alice", "POST /data/notes as alice"]);
    });

    it("does not send a write whose token had to be renewed first as the new account", async () => {
        const { tab, events } = await aliceThenBobElsewhere();
        expireHeldToken();

        await expect(tab.data.table("notes").create({ text: "alice's" })).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });

        expect(b.browser.data).toEqual([]);
        expect(events).toEqual(["SIGNED_IN:bob"]);
    });

    it.each([
        ["a read", (tab: Awaited<ReturnType<typeof b.load>>) => tab.data.table("notes").find()],
        ["an upload", (tab: Awaited<ReturnType<typeof b.load>>) => tab.storage.putObject({ file: new File(["x"], "x.txt"), key: "x.txt" })],
        ["a function call", (tab: Awaited<ReturnType<typeof b.load>>) => tab.functions.invoke("pay", { amount: 1 })]
    ])("nor %s, refused or renewed first", async (_name, ask) => {
        const { tab } = await aliceThenBobElsewhere();
        await expect(ask(tab)).rejects.toMatchObject({ status: 401 });
        expect(b.browser.data.filter((line) => line.endsWith("as bob"))).toEqual([]);
        expect(b.browser.data).toHaveLength(1);

        b.close();
        b = createCookieBrowser();
        const again = await aliceThenBobElsewhere();
        expireHeldToken();
        await expect(ask(again.tab)).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
        expect(b.browser.data).toEqual([]);
    });

    it("does not try the first account's password change on the new account", async () => {
        const { tab } = await aliceThenBobElsewhere();
        expireHeldToken();

        await expect(tab.auth.changePassword("old", "new")).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });

        expect(b.browser.auth).not.toContain("change-password");
    });

    it("sees the switch in the token when the refresh names no user", async () => {
        const { tab, events } = await aliceThenBobElsewhere();
        b.browser.refreshNamesUser = false;

        await expect(tab.data.table("notes").create({ text: "alice's" })).rejects.toMatchObject({ status: 401 });

        expect(b.browser.data).toEqual(["POST /data/notes as alice", "GET /auth/me as bob"]);
        expect(tab.auth.getSession()?.user).toMatchObject({ uid: "bob", email: "bob@x.test" });
        expect(events).toEqual(["SIGNED_IN:bob"]);
    });

    it("announces the new account when the scheduled refresh finds it", async () => {
        jest.useFakeTimers();
        const { tab, events } = await aliceThenBobElsewhere();

        await jest.advanceTimersByTimeAsync(59 * MINUTE);

        expect(events[0]).toBe("SIGNED_IN:bob");
        expect(tab.auth.getSession()?.user.uid).toBe("bob");
        // From here on the tab is Bob's, and works.
        await expect(tab.data.table("notes").create({ text: "bob's" })).resolves.toBeDefined();
        expect(b.browser.data).toEqual(["POST /data/notes as bob"]);
    });

    it("still sends the write again when it is the same account that signed in again", async () => {
        const tab = await b.load();
        await tab.auth.signInWithEmail("alice@x.test", "p");
        const other = await b.load();
        await other.auth.signOut();
        await other.auth.signInWithEmail("alice@x.test", "p");
        b.browser.data.length = 0;
        const events: string[] = [];
        tab.auth.onAuthStateChange((event) => { events.push(event); });

        await tab.data.table("notes").create({ text: "alice's" });

        expect(b.browser.data).toEqual(["POST /data/notes as alice", "POST /data/notes as alice"]);
        expect(events).toEqual(["TOKEN_REFRESHED"]);
    });
});

it("a write waiting for its token is not sent as an account signed in to in this tab meanwhile", async () => {
    const tab = await b.load();
    await tab.auth.signInWithEmail("alice@x.test", "p");
    b.browser.data.length = 0;
    const slow = deferred();
    b.browser.gates.set("/auth/refresh", slow.promise);
    expireHeldToken();

    const write = tab.data.table("notes").create({ text: "alice's" }).catch((e: unknown) => e);
    await flush();
    await tab.auth.signInWithEmail("bob@x.test", "p");
    slow.resolve();

    expect(await write).toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(b.browser.data).toEqual([]);
});

describe("writes queued offline by the first account", () => {
    const texts = async (store: MemoryOfflineStore, scope: string) =>
        (await store.listQueue(`${scope}|`)).map((op) => (op.data as { text?: string } | undefined)?.text);

    async function queuedByAlice(store: MemoryOfflineStore) {
        const tab = await b.load({ offline: { store, syncIntervalMs: 0, crossTab: false } });
        await tab.auth.signInWithEmail("alice@x.test", "p");
        await flush();
        b.browser.online = false;
        await tab.data.table("notes").create({ text: "one" });
        await tab.data.table("notes").create({ text: "two" });
        b.browser.online = true;
        const other = await b.load();
        await other.auth.signOut();
        await other.auth.signInWithEmail("bob@x.test", "p");
        b.browser.data.length = 0;
        return tab;
    }
    const writesAsBob = () => b.browser.data.filter((line) => line.startsWith("POST") && !line.endsWith("as alice"));

    it.each([
        ["refused", () => undefined],
        ["renewed first", expireHeldToken]
    ])("stay queued for that account when the token is %s", async (_name, before) => {
        const store = new MemoryOfflineStore();
        const tab = await queuedByAlice(store);
        before();

        await tab.offline!.sync();
        await flush();

        expect(tab.auth.getSession()?.user.uid).toBe("bob");
        expect(writesAsBob()).toEqual([]);
        expect(await texts(store, "alice")).toEqual(["one", "two"]);
        expect(await tab.offline!.pending()).toEqual([]);
    });

    /** Holds a queued write as it is marked sent, the last wait before it goes out. */
    class SlowStore extends MemoryOfflineStore {
        gate: Promise<void> | undefined;
        reached: (() => void) | undefined;
        override async enqueue(key: string, mutation: PendingMutation) {
            if (this.gate && mutation.sent) {
                this.reached?.();
                await this.gate;
            }
            return super.enqueue(key, mutation);
        }
    }

    it.each([1, 10])("are not sent as an account signed in to while one was going out (batches of %d)", async (replayBatchSize) => {
        const store = new SlowStore();
        const tab = await b.load({ offline: { store, syncIntervalMs: 0, crossTab: false, replayBatchSize } });
        await tab.auth.signInWithEmail("alice@x.test", "p");
        await flush();
        // Known to be offline, so neither is attempted before it is queued.
        Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
        await tab.data.table("notes").create({ text: "one" });
        await tab.data.table("notes").create({ text: "two" });
        Reflect.deleteProperty(navigator, "onLine");
        b.browser.data.length = 0;
        const held = deferred();
        const reached = deferred();
        store.gate = held.promise;
        store.reached = reached.resolve;

        const sync = tab.offline!.sync();
        await reached.promise;
        await tab.auth.signInWithEmail("bob@x.test", "p");
        held.resolve();
        await sync;
        await flush();

        expect(writesAsBob()).toEqual([]);
        expect(await texts(store, "alice")).toEqual(["one", "two"]);
    });

    it("nor is a write made online while its table was still loading", async () => {
        class SlowLoad extends MemoryOfflineStore {
            gate: Promise<void> | undefined;
            override async listCacheEntries(prefix: string) {
                if (prefix.startsWith("alice|")) await this.gate;
                return super.listCacheEntries(prefix);
            }
            override async listCache(prefix: string) {
                if (prefix.startsWith("alice|")) await this.gate;
                return super.listCache(prefix);
            }
        }
        const store = new SlowLoad();
        const held = deferred();
        store.gate = held.promise;
        const tab = await b.load({ offline: { store, syncIntervalMs: 0, crossTab: false } });
        await tab.auth.signInWithEmail("alice@x.test", "p");
        b.browser.data.length = 0;

        const write = tab.data.table("notes").create({ text: "alice's" });
        await flush();
        await tab.auth.signInWithEmail("bob@x.test", "p");
        held.resolve();
        await write;

        expect(writesAsBob()).toEqual([]);
        expect(await texts(store, "alice")).toEqual(["alice's"]);
    });
});

describe("signing in while a refresh is on its way", () => {
    /** Bob's session, and a refresh of it the server has answered whose cookie has not arrived. */
    async function bobRefreshing() {
        const tab = await b.load();
        await tab.auth.signInWithEmail("bob@x.test", "p");
        const slow = deferred();
        b.browser.late.set("/auth/refresh", slow.promise);
        const refresh = tab.auth.refreshSession().catch(() => undefined);
        await flush();
        b.browser.auth.length = 0;
        return { tab, slow, refresh };
    }

    it("leaves the browser with the one who signed in last", async () => {
        const { tab, slow, refresh } = await bobRefreshing();
        const signIn = tab.auth.signInWithEmail("ann@x.test", "p");
        await flush();
        slow.resolve();
        await Promise.all([refresh, signIn]);
        expect(tab.auth.getSession()?.user.uid).toBe("ann");
        await tab.auth.refreshSession();
        expect(tab.auth.getSession()?.user.uid).toBe("ann");
        expect((await b.load()).auth.getSession()?.user.uid).toBe("ann");
    });

    it("does not wait for ever for a refresh that is never answered", async () => {
        const { tab } = await bobRefreshing();
        jest.useFakeTimers();
        const signIn = tab.auth.signInWithEmail("ann@x.test", "p");
        await jest.advanceTimersByTimeAsync(4000);
        expect(b.browser.auth).toEqual([]);
        await jest.advanceTimersByTimeAsync(1500);
        expect((await signIn).user.uid).toBe("ann");
    });

    /** Web Locks, as far as a refresh uses them, in a page: a server process takes none. */
    async function withLocks(run: () => Promise<void>) {
        let last: Promise<unknown> = Promise.resolve();
        const request = (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
            const mine = last.then(callback);
            last = mine.catch(() => undefined);
            return mine;
        };
        const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request } } });
        Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
        try {
            await run();
        } finally {
            Reflect.deleteProperty(globalThis, "window");
            if (had) Object.defineProperty(globalThis, "navigator", had);
            else Reflect.deleteProperty(globalThis, "navigator");
        }
    }

    it("waits for one of another tab too, where the browser has locks", () => withLocks(async () => {
        const { slow, refresh } = await bobRefreshing();
        const other = b.open();
        const signIn = other.auth.signInWithEmail("ann@x.test", "p");
        await flush();
        expect(b.browser.auth).toEqual([]);
        slow.resolve();
        await Promise.all([refresh, signIn]);
        expect(other.auth.getSession()?.user.uid).toBe("ann");
        expect((await b.load()).auth.getSession()?.user.uid).toBe("ann");
    }));

    it("sends a sign-in that the app's own fetch gave up on only once", () => withLocks(async () => {
        const sent: string[] = [];
        const tab = await b.load({
            fetch: async (input, init) => {
                if (!String(input).endsWith("/login")) return b.fetchFn(input, init);
                sent.push("login");
                throw new DOMException("Timed out", "AbortError");
            }
        });
        await expect(tab.auth.signInWithEmail("ann@x.test", "p")).rejects.toThrow("Timed out");
        expect(sent).toEqual(["login"]);
    }));
});
