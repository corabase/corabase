import { describe, expect, it } from "@jest/globals";
import { parseOpenApiSpec } from "../src/components/ApiExplorer/parseSpec";
import type { OpenApiSpec } from "../src/components/ApiExplorer/types";

/**
 * The server's document writes a parameter and a response many endpoints share
 * once, and refers to it. The explorer listed the reference: a parameter with
 * no name, and a 401 with no description.
 */
const spec: OpenApiSpec = {
    openapi: "3.1.0",
    info: { title: "API", version: "1" },
    paths: {
        "/data/orders/{id}": {
            parameters: [
                { name: "id", in: "path", required: true, schema: { type: "string" } },
                { name: "include", in: "query", description: "of the path" }
            ],
            get: {
                parameters: [
                    { $ref: "#/components/parameters/RequestId" },
                    { name: "include", in: "query", description: "of the operation" },
                    { $ref: "#/components/parameters/Gone" }
                ],
                responses: {
                    200: { description: "The order" },
                    401: { $ref: "#/components/responses/Unauthorized" },
                    418: { $ref: "#/components/responses/Gone" }
                }
            }
        }
    },
    components: {
        parameters: { RequestId: { name: "X-Request-Id", in: "header", description: "Names the request" } },
        responses: { Unauthorized: { description: "Not signed in" } }
    }
};

describe("an OpenAPI document that refers to its parts", () => {
    const [endpoint] = parseOpenApiSpec(spec).allEndpoints;

    it("lists the parameter a reference stands for, and those of the path", () => {
        expect(endpoint.parameters.map(({ name, in: where, description }) => [name, where, description])).toEqual([
            ["id", "path", undefined],
            ["X-Request-Id", "header", "Names the request"],
            // The operation's own, over the path's of the same name.
            ["include", "query", "of the operation"]
        ]);
    });

    it("describes the response a reference stands for", () => {
        expect(endpoint.responses).toEqual({
            200: { description: "The order" },
            401: { description: "Not signed in" },
            // Nothing there to describe it: still a status it answers with.
            418: {}
        });
    });
});
