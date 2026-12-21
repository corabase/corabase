/**
 * Module-level handles resolve to the backend running the code.
 *
 * `rebase` (from `@corabase/server` or `/functions`), a topic handle's
 * `publish` and a queue handle's `enqueue` are written once, at module scope,
 * and shared by every backend in the process. Inside a backend's scope — the
 * request, cron run or job it is serving — they reach that backend; outside
 * every scope, the process default `setDefaultBackend` installed.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import {
    queue,
    resetDeclaredQueueConsumers,
    resetDeclaredResources,
    resetDeclaredSubscriptions,
    topic,
    unsupportedMethod,
    type QueueRuntime,
    type CorabaseServerClient,
    type TopicRuntime
} from "@corabase/types";
import { buildSdkData } from "@corabase/common";
import { corabase } from "../src/index";
import { runInBackendScope, setDefaultBackendScope, type BackendScope } from "../src/backend/scope";
import { _resetCorabaseMock } from "../src/singleton";
import { fakeDataDriver } from "./helpers/server-a-fakes";

/** A member the scope never calls: calling it fails the test, saying which. */
function notUsed<F>(member: string): F {
    return unsupportedMethod<F>(`${member} is not used by this test`);
}

/**
 * A whole `CorabaseServerClient` that says its name, every member of it
 * refusing: the scope merely forwards the client, and its name is all this reads.
 */
function namedClient(name: string): CorabaseServerClient & { name: string } {
    return {
        name,
        dataAsAdmin: buildSdkData(fakeDataDriver()),
        auth: {
            getUser: notUsed("auth.getUser"),
            getSession: notUsed("auth.getSession"),
            signOut: notUsed("auth.signOut"),
            onAuthStateChange: notUsed("auth.onAuthStateChange"),
            refreshSession: notUsed("auth.refreshSession")
        },
        email: {
            send: notUsed("email.send"),
            isConfigured: notUsed("email.isConfigured")
        },
        push: {
            isConfigured: notUsed("push.isConfigured"),
            publicKey: notUsed("push.publicKey"),
            sendToUser: notUsed("push.sendToUser"),
            sendToSubscriptions: notUsed("push.sendToSubscriptions"),
            subscriptionsOf: notUsed("push.subscriptionsOf")
        },
        sql: notUsed("sql"),
        sqlAsAdmin: notUsed("sqlAsAdmin"),
        bucket: notUsed("bucket")
    };
}

/** A backend as the scope sees one: a client that says its name, and runtimes that record what reached them. */
function fakeBackend(name: string): BackendScope & { published: unknown[]; enqueued: unknown[] } {
    const published: unknown[] = [];
    const enqueued: unknown[] = [];
    const topics: TopicRuntime = { publish: async (t, event) => { published.push({ t, event }); } };
    const queues: QueueRuntime = { enqueue: async (q, payload) => { enqueued.push({ q, payload }); return { id: `${name}-job` }; } };
    return { corabase: namedClient(name), topics, queues, published, enqueued };
}

afterEach(() => {
    setDefaultBackendScope(undefined);
    _resetCorabaseMock();
    resetDeclaredResources();
    resetDeclaredSubscriptions();
    resetDeclaredQueueConsumers();
});

describe("inside a backend's scope", () => {
    it("rebase is that backend's client, across awaits, and each scope is its own", async () => {
        const a = fakeBackend("A");
        const b = fakeBackend("B");
        const seen = await Promise.all([
            runInBackendScope(a, async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                return Reflect.get(corabase, "name");
            }),
            runInBackendScope(b, async () => Reflect.get(corabase, "name"))
        ]);
        expect(seen).toEqual(["A", "B"]);
    });

    it("a topic publishes, and a queue enqueues, into that backend", async () => {
        const signups = topic<{ id: string }>("signups");
        const thumbnails = queue<{ key: string }>("thumbnails");
        const a = fakeBackend("A");
        const b = fakeBackend("B");

        await runInBackendScope(a, () => signups.publish({ id: "1" }));
        await runInBackendScope(b, () => thumbnails.enqueue({ key: "k" }));

        expect(a.published).toEqual([{ t: "signups", event: { id: "1" } }]);
        expect(b.published).toEqual([]);
        expect(b.enqueued).toEqual([{ q: "thumbnails", payload: { key: "k" } }]);
        expect(a.enqueued).toEqual([]);
    });
});

describe("outside every scope", () => {
    it("topics and queues reach the process default, and refuse by name when there is none", async () => {
        const signups = topic<{ id: string }>("signups");
        // Enter a scope once, as a served request would, so the handles route.
        await runInBackendScope(fakeBackend("X"), async () => undefined);

        await expect(signups.publish({ id: "1" })).rejects.toThrow(/declares no topics/);

        const fallback = fakeBackend("Default");
        setDefaultBackendScope(fallback);
        await signups.publish({ id: "2" });
        expect(fallback.published).toEqual([{ t: "signups", event: { id: "2" } }]);
    });
});
