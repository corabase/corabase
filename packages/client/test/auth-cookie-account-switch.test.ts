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
