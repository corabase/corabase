import { afterEach, describe, expect, it } from "@jest/globals";
import { currentAmbientTransaction, setAmbientTransactionResolver } from "../src/db/ambient-transaction";
import type { AmbientTransaction } from "../src/db/ambient-transaction";
import { WebhookDispatcher } from "../src/services/webhook-service";
import type { JobQueueClient } from "../src/jobs";

/**
 * The slot the driver publishes a write's transaction in is found by name, and
 * the two sides ship separately: the runtime image supplies this package, a
 * bundle brings the Postgres driver it was built with. The name was
 * `rebase.server.ambientTransactionResolver` through 0.41.0 and is
 * `corabase.server.ambientTransactionResolver` after it. Renamed on both sides
 * at once, a 0.41.0 driver under the next server published under a name nobody
 * read: jobs and webhooks raised inside a write went out on their own, before
 * its commit and after its rollback, and nothing said so.
 *
 * So the reader takes either name and the writers write both. Each case here
 * installs the resolver under ONE name, as the other side's older copy does.
 */
const SLOT = Symbol.for("corabase.server.ambientTransactionResolver");
const LEGACY_SLOT = Symbol.for("rebase.server.ambientTransactionResolver");

function transaction(): AmbientTransaction & { onCommit: Array<() => void> } {
    const onCommit: Array<() => void> = [];
    return {
        onCommit,
        exec: async () => [],
        afterCommit: (fn) => { onCommit.push(fn); }
    };
}

afterEach(() => {
    Reflect.deleteProperty(globalThis, SLOT);
    Reflect.deleteProperty(globalThis, LEGACY_SLOT);
});

describe("the ambient transaction slot, across the rename", () => {
    it("finds the transaction a 0.40/0.41.0 driver published (the pre-rename name only)", () => {
        const tx = transaction();
        Reflect.set(globalThis, LEGACY_SLOT, () => tx);

        expect(currentAmbientTransaction()).toBe(tx);
    });

    it("finds the transaction published under today's name only", () => {
        const tx = transaction();
        Reflect.set(globalThis, SLOT, () => tx);

        expect(currentAmbientTransaction()).toBe(tx);
    });

    it("asks the other name's resolver when the first one is outside a write", () => {
        // Two copies of the driver in one process: each publishes its own
        // resolver, and only one of them is inside the write.
        const tx = transaction();
        Reflect.set(globalThis, SLOT, () => undefined);
        Reflect.set(globalThis, LEGACY_SLOT, () => tx);

        expect(currentAmbientTransaction()).toBe(tx);
    });

    it("is undefined when neither name holds a resolver", () => {
        expect(currentAmbientTransaction()).toBeUndefined();
    });

    it("the setter publishes under both names, for a reader that knows only the old one", () => {
        const tx = transaction();
        setAmbientTransactionResolver(() => tx);

        const legacy: unknown = Reflect.get(globalThis, LEGACY_SLOT);
        const current: unknown = Reflect.get(globalThis, SLOT);
        expect(typeof legacy).toBe("function");
        expect(legacy).toBe(current);
        expect(typeof legacy === "function" ? legacy() : undefined).toBe(tx);
    });

    it("the setter clears both names", () => {
        setAmbientTransactionResolver(() => transaction());
        setAmbientTransactionResolver(undefined);

        expect(Reflect.get(globalThis, SLOT)).toBeUndefined();
        expect(Reflect.get(globalThis, LEGACY_SLOT)).toBeUndefined();
        expect(currentAmbientTransaction()).toBeUndefined();
    });

    it("a webhook raised inside a write of a 0.41.0 driver waits for that write's commit", async () => {
        const enqueued: unknown[] = [];
        const queue: JobQueueClient = {
            enqueue: async (_task, payload) => {
                enqueued.push(payload);
                return `job-${enqueued.length}`;
            }
        };
        const dispatcher = new WebhookDispatcher({ jobQueue: queue });
        dispatcher.setWebhooks([{
            id: "wh-1",
            url: "https://example.test/hook",
            table: "orders",
            events: ["INSERT"],
            enabled: true
        }]);
        const tx = transaction();
        Reflect.set(globalThis, LEGACY_SLOT, () => tx);

        dispatcher.enqueueEntityChange("orders", "INSERT", "1", { id: "1" });
        await dispatcher.flush();
        expect(enqueued).toHaveLength(0);
        expect(tx.onCommit).toHaveLength(1);

        Reflect.deleteProperty(globalThis, LEGACY_SLOT);
        for (const fn of tx.onCommit.splice(0)) fn();
        await dispatcher.flush();
        expect(enqueued).toHaveLength(1);
    });
});
