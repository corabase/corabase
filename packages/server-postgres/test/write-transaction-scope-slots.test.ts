/**
 * The driver publishes the write it is inside to `@corabase/server` through a
 * slot on `globalThis`, found by name. The two packages ship separately (the
 * runtime image supplies the server, a bundle brings this driver), so the name
 * is a wire name: a server from 0.40/0.41.0 reads
 * `rebase.server.ambientTransactionResolver`, a later one reads
 * `corabase.server.ambientTransactionResolver`. The driver writes both, or a
 * bundle built today loses "jobs and webhooks ride the write" on a 0.41 image.
 *
 * Each case reads ONE name, as that server version does.
 */
import { describe, it, expect } from "@jest/globals";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

import { currentWriteScope, runInWriteScope, WriteTransactionScope } from "../src/services/write-transaction-scope";

/** What a server does with the slot: call whatever is published under its name. */
function resolveThrough(key: string): unknown {
    const resolver: unknown = Reflect.get(globalThis, Symbol.for(key));
    return typeof resolver === "function" ? resolver() : undefined;
}

function boundScope(): WriteTransactionScope {
    const scope = new WriteTransactionScope();
    // Bound is what makes a scope current. The pool never connects: nothing here runs a statement.
    scope.bind(drizzle(new Pool()), async () => []);
    return scope;
}

describe("the ambient transaction slot, as the driver writes it", () => {
    it("a 0.40/0.41.0 server (the pre-rename name) finds the write it is inside", async () => {
        const scope = boundScope();
        const seen = await runInWriteScope(scope, async () => resolveThrough("rebase.server.ambientTransactionResolver"));
        expect(seen).toBe(scope);
    });

    it("today's server finds the write it is inside", async () => {
        const scope = boundScope();
        const seen = await runInWriteScope(scope, async () => resolveThrough("corabase.server.ambientTransactionResolver"));
        expect(seen).toBe(scope);
    });

    it("both names hold the same resolver, and it answers nothing outside a write", () => {
        expect(Reflect.get(globalThis, Symbol.for("rebase.server.ambientTransactionResolver"))).toBe(currentWriteScope);
        expect(Reflect.get(globalThis, Symbol.for("corabase.server.ambientTransactionResolver"))).toBe(currentWriteScope);
        expect(resolveThrough("rebase.server.ambientTransactionResolver")).toBeUndefined();
        expect(resolveThrough("corabase.server.ambientTransactionResolver")).toBeUndefined();
    });
});
