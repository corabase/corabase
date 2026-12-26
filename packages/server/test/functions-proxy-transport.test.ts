import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { runInThisContext } from "node:vm";
import zlib from "node:zlib";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamText } from "hono/streaming";

import type { HonoEnv } from "../src/api/types";
import { createFunctionsProxy } from "../src/functions/proxy";
import { responseCompression } from "../src/utils/compression";
import { logger } from "../src/utils/logger";

/**
 * What the hop to the functions process does to a request and to its answer.
 *
 * `functions-proxy.test.ts` compares what a function sees with and without the
 * hop. Here the upstream is a bare HTTP server and the client a bare HTTP
 * client, because `fetch` hides, on either side, the very things under test:
 * framing, connection headers, the encoded bytes, who closed the connection.
 */

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let handle: Handler;
let upstream: http.Server;
let api: ReturnType<typeof serve>;
let port: number;

const portOf = (server: { address(): AddressInfo | string | null }): number => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("not listening on a port");
    return address.port;
};

function mount(upstreamPort: number): Hono<HonoEnv> {
    const app = new Hono<HonoEnv>();
    // As the API process compresses everything under its base path.
    app.use("/*", responseCompression());
    app.route("/api/functions", createFunctionsProxy({
        upstream: `http://127.0.0.1:${upstreamPort}`,
        basePath: "/api/functions"
    }));
    return app;
}

const listening = (app: Hono<HonoEnv>): Promise<ReturnType<typeof serve>> => new Promise(resolve => {
    const server = serve({ fetch: app.fetch, port: 0 }, () => resolve(server));
});

beforeAll(async () => {
    upstream = http.createServer((request, response) => handle(request, response));
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    api = await listening(mount(portOf(upstream)));
    port = portOf(api);
});

afterEach(() => {
    jest.restoreAllMocks();
});

afterAll(async () => {
    await new Promise<void>(resolve => api.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
});

interface Answer {
    status: number | undefined;
    headers: IncomingHttpHeaders;
    body: Buffer;
}

/** One request to the API process, its answer as it is on the wire. */
function send(options: http.RequestOptions, body?: string, server = port): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const request = http.request({ port: server, host: "127.0.0.1", path: "/api/functions/x", agent: false,
...options }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        });
        request.on("error", reject);
        // A client that expects `100 Continue` holds its body until it has it.
        if (request.getHeader("expect")) {
            request.on("continue", () => request.end(body));
            request.flushHeaders();
        } else {
            request.end(body);
        }
    });
}

/** An upstream that reports the request it received. */
const echo: Handler = (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => response.end(JSON.stringify({
        method: request.method,
        headers: request.headers,
        body: Buffer.concat(chunks).toString()
    })));
};

const received = (answer: Answer): { method: string; headers: Record<string, string>; body: string } =>
    JSON.parse(answer.body.toString());

describe("a request on its way to the functions process", () => {
    it("is forwarded when the client waits for 100 Continue", async () => {
        // curl does this for any upload over a megabyte.
        handle = echo;
        const answer = await send({ method: "POST", headers: { expect: "100-continue", "content-length": 5 } }, "hello");

        expect(answer.status).toBe(200);
        expect(received(answer).body).toBe("hello");
        expect(received(answer).headers).not.toHaveProperty("expect");
    });

    it("leaves behind the headers its Connection header names, and gains none", async () => {
        handle = echo;
        const answer = await send({
            method: "POST",
            headers: {
                connection: "keep-alive, X-Hop",
                "x-hop": "this connection only",
                "keep-alive": "timeout=9",
                "proxy-connection": "keep-alive",
                te: "trailers",
                "x-end": "to end"
            }
        }, "hello");

        const { headers } = received(answer);
        expect(Object.keys(headers).sort()).toEqual(["connection", "host", "transfer-encoding", "x-end", "x-forwarded-for"]);
        expect(headers.connection).toBe("keep-alive");
    });

    it("keeps the body of a DELETE", async () => {
        handle = echo;
        const answer = await send({ method: "DELETE", headers: { "content-length": 5 } }, "hello");

        expect(received(answer)).toMatchObject({ method: "DELETE", body: "hello" });
    });

    it("sends a POST without a body as one", async () => {
        handle = echo;
        const answer = await send({ method: "POST" });

        expect(received(answer)).toMatchObject({ method: "POST", body: "", headers: { "content-length": "0" } });
    });
});

describe("an answer on its way back", () => {
    it("leaves behind the headers its Connection header names", async () => {
        handle = (_request, response) => {
            response.writeHead(200, { connection: "close, X-Hop", "x-hop": "this connection only", "x-end": "to end" });
            response.end("ok");
        };
        const answer = await send({});

        expect(answer.headers).toHaveProperty("x-end", "to end");
        expect(answer.headers).not.toHaveProperty("x-hop");
    });

    it("arrives in the encoding, and with the length, the function gave it", async () => {
        const gzipped = zlib.gzipSync("a".repeat(5000));
        handle = (_request, response) => {
            response.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": gzipped.byteLength });
            response.end(gzipped);
        };
        const answer = await send({ headers: { "accept-encoding": "gzip" } });

        expect(answer.headers).toMatchObject({ "content-encoding": "gzip", "content-length": String(gzipped.byteLength) });
        expect(answer.body.equals(gzipped)).toBe(true);
    });

    it("tells a HEAD request the length", async () => {
        handle = (_request, response) => {
            response.writeHead(200, { "content-type": "application/pdf", "content-length": 12345 });
            response.end();
        };
        const answer = await send({ method: "HEAD" });

        expect(answer.status).toBe(200);
        expect(answer.headers).toHaveProperty("content-length", "12345");
    });

    it.each([204, 304])("may be a %i, which has no body", async (status) => {
        handle = (_request, response) => {
            response.writeHead(status, { etag: "\"v1\"" });
            response.end();
        };
        const answer = await send({});

        expect(answer.status).toBe(status);
        expect(answer.headers).toHaveProperty("etag", "\"v1\"");
    });

    it("streams text to a client that accepts gzip as the function writes it", async () => {
        let finish: () => void = () => undefined;
        const finished = new Promise<void>(resolve => { finish = resolve; });
        const functions = new Hono<HonoEnv>();
        functions.use("/*", responseCompression());
        functions.get("/api/functions/x", (c) => streamText(c, async (stream) => {
            await stream.write("first");
            await finished;
            await stream.write("second");
        }));
        const functionsServer = await listening(functions);
        const apiServer = await listening(mount(portOf(functionsServer)));
        try {
            const first = await new Promise<string>((resolve, reject) => {
                const request = http.get({
                    port: portOf(apiServer),
                    host: "127.0.0.1",
                    path: "/api/functions/x",
                    agent: false,
                    headers: { "accept-encoding": "gzip" }
                }, (response) => {
                    response.once("data", (chunk: Buffer) => {
                        resolve(chunk.toString());
                        finish();
                    });
                    response.resume();
                });
                request.on("error", reject);
                // The function never finishes on its own, so a hop that waits
                // for the end of the stream delivers nothing at all.
                setTimeout(() => {
                    resolve("(nothing arrived)");
                    finish();
                }, 2000).unref();
            });
            expect(first).toBe("first");
        } finally {
            await new Promise<void>(resolve => apiServer.close(() => resolve()));
            await new Promise<void>(resolve => functionsServer.close(() => resolve()));
        }
    });
});

describe("a caller that hangs up", () => {
    /** Resolves when the upstream's side of the request closes unfinished. */
    function upstreamThat(answers: (response: ServerResponse) => void): { started: Promise<void>; closed: Promise<string> } {
        let start: () => void = () => undefined;
        const started = new Promise<void>(resolve => { start = resolve; });
        const closed = new Promise<string>(resolve => {
            handle = (_request, response) => {
                response.on("close", () => resolve(response.writableFinished ? "finished" : "aborted"));
                answers(response);
                start();
            };
            setTimeout(() => resolve("still running"), 2000).unref();
        });
        return { started, closed };
    }

    it("ends the function's request before it answered, and is not reported as an unreachable upstream", async () => {
        const errors = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { started, closed } = upstreamThat(() => undefined);
        const request = http.get({ port, host: "127.0.0.1", path: "/api/functions/x", agent: false });
        request.on("error", () => undefined);
        await started;
        request.destroy();

        expect(await closed).toBe("aborted");
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(errors).not.toHaveBeenCalled();
    });

    it("ends the function's request in the middle of its answer", async () => {
        const errors = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { closed } = upstreamThat((response) => { response.write("first"); });
        const request = http.get({ port, host: "127.0.0.1", path: "/api/functions/x", agent: false }, (response) => {
            response.on("error", () => undefined);
            response.once("data", () => request.destroy());
        });
        request.on("error", () => undefined);

        expect(await closed).toBe("aborted");
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(errors).not.toHaveBeenCalled();
    });

    it("ends the function's request in the middle of an upload", async () => {
        const errors = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { started, closed } = upstreamThat(() => undefined);
        const request = http.request({ port, host: "127.0.0.1", path: "/api/functions/x", agent: false, method: "POST" });
        request.on("error", () => undefined);
        request.write("the first part");
        await started;
        request.destroy();

        expect(await closed).toBe("aborted");
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(errors).not.toHaveBeenCalled();
    });
});

describe("how long a function may be quiet", () => {
    /**
     * `fetch` gives up on a response whose headers, or next bytes, take more
     * than 300 seconds. A test cannot wait that long, so the same limits are
     * set to a second for the process's `fetch` — in the realm Node runs it in,
     * which is not the one jest gives a test.
     */
    const DISPATCHER = Symbol.for("undici.globalDispatcher.1");
    let main: object;
    let original: unknown;

    beforeAll(async () => {
        // The dispatcher exists once `fetch` has been used.
        handle = echo;
        await (await fetch(`http://127.0.0.1:${portOf(upstream)}/`)).text();
        const realm: unknown = runInThisContext("globalThis");
        if (typeof realm !== "object" || realm === null) throw new Error("no main realm");
        main = realm;
        original = Reflect.get(main, DISPATCHER);
        if (typeof original !== "object" || original === null) throw new Error("fetch has no dispatcher to shorten");
        Reflect.set(main, DISPATCHER, Reflect.construct(original.constructor, [{ headersTimeout: 1000, bodyTimeout: 1000 }]));
    });

    afterAll(() => {
        Reflect.set(main, DISPATCHER, original);
    });

    // Longer than the four seconds an idle connection to the upstream is kept.
    const QUIET_MS = 5000;

    it("is for the functions process to say, before it answers and between two parts of an answer", async () => {
        handle = (request, response) => {
            if (request.url?.endsWith("/late")) {
                setTimeout(() => response.end("late"), QUIET_MS);
                return;
            }
            response.write("first ");
            setTimeout(() => response.end("second"), QUIET_MS);
        };
        const [late, stream] = await Promise.allSettled([
            send({ path: "/api/functions/late" }),
            send({ path: "/api/functions/stream" })
        ]);

        expect(late.status === "fulfilled" && `${late.value.status} ${late.value.body.toString()}`).toBe("200 late");
        expect(stream.status === "fulfilled" && `${stream.value.status} ${stream.value.body.toString()}`).toBe("200 first second");
    }, 20_000);
});
