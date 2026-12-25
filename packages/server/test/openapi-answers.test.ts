import { describe, expect, it } from "@jest/globals";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { generateOpenApiSpec } from "../src/api/openapi-generator";
import { openApiDocument, type OpenApiOperation } from "./helpers/server-b-g1-openapi";
import { tablesFromCollections } from "./helpers/tables";

/**
 * Every status an operation can answer is in the document.
 *
 * A generated client knows the answers the document lists and no others: a
 * create that collides with a unique column (409), a call over the rate limit
 * (429) and a database that is not there (503) reached it as "unexpected
 * status". The statuses below are the ones the routes answer
 * (`rest/api-generator.ts`, `errors.ts`, the body limit in
 * `init/middlewares.ts`).
 */

const books: LegacyCollectionConfig = {
    slug: "books", name: "Books", singularName: "Book", table: "books",
    properties: { title: { name: "Title", type: "string", validation: { required: true, unique: true } } }
};

const spec = openApiDocument(generateOpenApiSpec(tablesFromCollections([books]).descriptors));
const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item).flatMap(([verb, operation]): [string, OpenApiOperation][] =>
        Array.isArray(operation) ? [] : [[`${verb.toUpperCase()} ${path}`, operation]]));
const operation = (route: string): OpenApiOperation => {
    const found = operations.find(([name]) => name === route);
    if (!found) throw new Error(`${route} is not in the document`);
    return found[1];
};
const statuses = (op: OpenApiOperation) => Object.keys(op.responses ?? {});
const without = (needed: readonly string[], of: [string, OpenApiOperation][]) =>
    of.filter(([, op]) => needed.some(status => !statuses(op).includes(status))).map(([route]) => route);

/** A POST that only reads: a listing or a count with its parameters in the body. */
const reads = (route: string) => route.startsWith("GET ") || /\/(query|count)$/.test(route);

describe("the answers an operation lists", () => {
    it("include the rate limit and an unreachable database, on every one", () => {
        expect(without(["429", "503"], operations)).toEqual([]);
    });

    it("include a body over the size limit, wherever there is a body", () => {
        expect(without(["413"], operations.filter(([, op]) => op.requestBody))).toEqual([]);
        expect(statuses(operation("GET /data/books"))).not.toContain("413");
    });

    it("include a conflict on every write, and not on a read", () => {
        expect(without(["409"], operations.filter(([route]) => !reads(route)))).toEqual([]);
        expect(operations.filter(([route, op]) => reads(route) && statuses(op).includes("409"))).toEqual([]);
        expect(operation("POST /data/books").responses?.["409"]?.description).toMatch(/unique/);
    });

    it("name the reused key wherever the Idempotency-Key is taken, the single create included", () => {
        const keyed = operations.filter(([, op]) => op.parameters?.some(parameter => parameter.name === "Idempotency-Key"));
        expect(keyed.map(([route]) => route)).toContain("POST /data/books");
        expect(without(["409", "422"], keyed)).toEqual([]);
    });

    it("keep what is said of one operation's 400 over the general sentence", () => {
        expect(operation("POST /data/books/bulk").responses?.["400"]?.description).toMatch(/per-batch limit/);
        expect(operation("POST /data/_batch").responses?.["400"]?.description).toMatch(/Nothing was written/);
    });
});
