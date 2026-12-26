import { afterEach, expect, it } from "@jest/globals";
import { createAuth } from "../src/auth";
import { createTransport } from "../src/transport";

/**
 * Node has Web Locks since version 24, and one process holds the clients of
 * everybody a server renders for. The lock around a refresh is for the tabs of
 * one browser, which share a session: taken here, twenty people were refreshed
 * one after the other, and one answer that never came held up all of them for
 * five seconds each.
 */

const locksBefore = Object.getOwnPropertyDescriptor(navigator, "locks");
afterEach(() => {
    if (locksBefore) Object.defineProperty(navigator, "locks", locksBefore);
    else Reflect.deleteProperty(navigator, "locks");
});

/** The process's locks, as Node's own: one holder of a name at a time. */
function giveNodeItsLocks() {
    let last: Promise<unknown> = Promise.resolve();
    const request = (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
        const mine = last.then(callback);
        last = mine.catch(() => undefined);
        return mine;
    };
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true, writable: true });
}

function session(uid: string): Response {
    return new Response(JSON.stringify({
        user: { uid, email: `${uid}@x.test`, roles: [] },
        tokens: { accessToken: `access-${uid}`, refreshToken: uid, accessTokenExpiresAt: Date.now() + 3_600_000 }
    }), { status: 200, headers: { "content-type": "application/json" } });
}

async function signedIn(uid: string, refresh: () => Promise<Response>) {
    const kept = new Map<string, string>();
    const fetchFn = async (input: unknown) => String(input).endsWith("/refresh") ? refresh() : session(uid);
    const auth = createAuth(createTransport({ baseUrl: "http://localhost:3001", fetch: fetchFn }), {
        storage: {
            getItem: (key) => kept.get(key) ?? null,
            setItem: (key, value) => { kept.set(key, value); },
            removeItem: (key) => { kept.delete(key); }
        }
    });
    await auth.signInWithEmail(`${uid}@x.test`, "p");
    return auth;
}

it("does not hold one person's refresh up for another one's in a server process", async () => {
    giveNodeItsLocks();
    let answer: (response: Response) => void = () => undefined;
    const slow = await signedIn("slow", () => new Promise<Response>((resolve) => { answer = resolve; }));
    const quick = await signedIn("quick", async () => session("quick"));

    const waiting = slow.refreshSession();
    const outcome = await Promise.race([
        quick.refreshSession().then((s) => s.user.uid),
        new Promise<string>((resolve) => { setTimeout(() => resolve("held up"), 500); })
    ]);
    answer(session("slow"));
    await waiting;
    expect(outcome).toBe("quick");
});
