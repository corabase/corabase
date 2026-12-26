import { CorabaseApiError } from "@corabase/types";
import { CALLBACK_REJECTED, toCallbackError } from "./callback-errors";

/**
 * The behaviour under test is the one both `docs/collections/callbacks.md` and
 * `docs/backend/hooks.md` promised and neither delivered: a `before*` callback
 * that throws blocks the write with a **400 carrying the author's message**,
 * rather than a 500 whose body the normalizer masks to "Internal Server Error".
 */
describe("toCallbackError", () => {
    it("turns a plain Error into a 400 that keeps the author's message", () => {
        const out = toCallbackError(new Error("Price cannot be negative"), "beforeSave", "products");
        expect(out).toBeInstanceOf(CorabaseApiError);
        const err = out as CorabaseApiError;
        expect(err.status).toBe(400);
        expect(err.code).toBe(CALLBACK_REJECTED);
        expect(err.message).toBe("Price cannot be negative");
        expect(err.details).toEqual({ stage: "beforeSave", path: "products" });
    });

    it("keeps the original as `cause`, so the log still has the stack", () => {
        const thrown = new Error("nope");
        const err = toCallbackError(thrown, "beforeDelete", "orders") as CorabaseApiError;
        expect((err as { cause?: unknown }).cause).toBe(thrown);
    });

    it("passes through a CorabaseApiError, which is how a callback picks its own status", () => {
        // The class a `config/collections/*.ts` file can import: that file is
        // bundled into the admin SPA, so the server's `ApiError` is unreachable
        // from it and this is the only typed option an author has.
        const thrown = new CorabaseApiError("That title is taken", { status: 409, code: "TITLE_TAKEN" });
        expect(toCallbackError(thrown, "beforeSave", "posts")).toBe(thrown);
    });

    it("passes through the server's ApiError shape, matched structurally", () => {
        // Structural, not `instanceof`: a monorepo can resolve two copies of a
        // package and `instanceof` is false across them.
        const apiError = Object.assign(new Error("forbidden"), { statusCode: 403, code: "FORBIDDEN" });
        expect(toCallbackError(apiError, "beforeSave", "posts")).toBe(apiError);
    });

    describe("a failure the hook ran into, not one it raised", () => {
        const wrapped = (message: string, cause: unknown) => new Error(message, { cause });
        const coded = (message: string, fields: Record<string, unknown>) => Object.assign(new Error(message), fields);
        const query = (cause: unknown) => Object.assign(
            wrapped("Failed query: insert into \"audit\" values ($1)\nparams: ada@example.com", cause),
            { query: "insert into \"audit\" values ($1)" }
        );

        it.each([
            ["the database's own error", coded("deadlock detected", { code: "40P01" })],
            ["a failed query of the hook's", query(coded("duplicate key value", { code: "23505" }))],
            ["a nested write the driver put into words", wrapped("Database error in \"notes\" [57014]", query(coded("canceling statement", { code: "57014" })))],
            ["a connection lost under a query", query(new Error("Connection terminated unexpectedly"))],
            ["no answer to a query in time", query(new Error("Query read timeout"))],
            ["a connection closed under a query", query(new Error("Connection terminated"))],
            ["no connection free in time", new Error("timeout exceeded when trying to connect")],
            ["the database refusing connections", query(coded("connect ECONNREFUSED 10.0.0.3:5432", { code: "ECONNREFUSED", syscall: "connect" }))],
            ["a broken pipe, whose code has a SQLSTATE's shape", coded("write EPIPE", { code: "EPIPE", syscall: "write" })],
            ["every address of a host refusing", wrapped("fetch failed", coded("", { code: "ECONNREFUSED", errors: [coded("a", { code: "ECONNREFUSED", syscall: "connect" })] }))],
            ["an outage in the author's words", wrapped("Could not check the stock", query(coded("terminating connection", { code: "57P01" })))]
        ])("passes through %s", (_name, thrown) => {
            expect(toCallbackError(thrown, "afterSave", "orders")).toBe(thrown);
        });

        it("keeps a rule's own words for a value the database refused", () => {
            const thrown = wrapped("That name is taken", query(coded("duplicate key value", { code: "23505" })));
            expect(toCallbackError(thrown, "beforeSave", "teams")).toMatchObject({ status: 400, code: CALLBACK_REJECTED, message: "That name is taken" });
        });

        it("does not take an application's own code for one", () => {
            expect(toCallbackError(coded("Too early", { code: "EARLY" }), "beforeSave", "teams")).toMatchObject({ status: 400, message: "Too early" });
        });
    });

    it("handles a thrown string, and a thrown non-error", () => {
        expect((toCallbackError("just a string", "beforeSave", "p") as CorabaseApiError).message)
            .toBe("just a string");
        expect((toCallbackError({ weird: true }, "beforeSave", "p") as CorabaseApiError).message)
            .toBe("beforeSave rejected the write");
    });

    it("keeps the message of a thrown object that is not an Error", () => {
        expect(toCallbackError({ message: "The card was declined", type: "card_error" }, "beforeSave", "orders"))
            .toMatchObject({ status: 400, code: CALLBACK_REJECTED, message: "The card was declined" });
        expect(toCallbackError({ message: 5 }, "beforeSave", "orders")).toMatchObject({ message: "beforeSave rejected the write" });
        expect(toCallbackError("", "beforeSave", "orders")).toMatchObject({ message: "beforeSave rejected the write" });
    });

    it("does not mistake a null throw for an object carrying a status", () => {
        const err = toCallbackError(null, "beforeSave", "p") as CorabaseApiError;
        expect(err.status).toBe(400);
    });
});
