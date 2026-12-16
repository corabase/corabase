/**
 * The driver publishes the write it is inside to `@corabase/server` through a
 * slot on `globalThis`, found by name. The two packages ship separately (the
 * runtime image supplies the server, a bundle brings this driver), so the name
 * is a wire name: `corabase.server.ambientTransactionResolver`, which every
 * server since 0.42 reads. A 0.40/0.41.0 server read only
 * `rebase.server.ambientTransactionResolver`; no image that old runs a bundle
 * built now, so the driver no longer writes it.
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
    it("today's server finds the write it is inside", async () => {
        const scope = boundScope();
        const seen = await runInWriteScope(scope, async () => resolveThrough("corabase.server.ambientTransactionResolver"));
        expect(seen).toBe(scope);
    });

    it("only the Corabase name holds the resolver, and it answers nothing outside a write", () => {
        expect(Reflect.get(globalThis, Symbol.for("rebase.server.ambientTransactionResolver"))).toBeUndefined();
        expect(Reflect.get(globalThis, Symbol.for("corabase.server.ambientTransactionResolver"))).toBe(currentWriteScope);
        expect(resolveThrough("corabase.server.ambientTransactionResolver")).toBeUndefined();
    });
});
