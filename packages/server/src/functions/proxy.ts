/**
 * Forwarding `/api/functions/*` to the process that serves it.
 *
 * A split deployment normally puts a reverse proxy in front and routes the path
 * there. This exists so it does not have to: set `CORABASE_FUNCTIONS_UPSTREAM` on
 * the API process and the two-container topology presents the identical URL
 * surface as the one-container one, with nothing new to install and nothing for
 * a client or an SDK to know about.
 *
 * It is a transport hop, not a trust boundary. Nothing is authenticated or
 * authorised here: the upstream runs the same auth middleware against the same
 * `JWT_SECRET` and must see the original `Authorization` header, so re-deciding
 * anything on the way through would put two answers where the system has one.
 */
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Hono, type Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { HonoEnv } from "../api/types";
import { ApiError, errorHandler } from "../api/errors";
import { webStream } from "../services/outbound-post";
import { logger } from "../utils/logger";

/**
 * Headers that describe *this* connection rather than the request, and so must
 * not be copied onto a new one. So is any header the message's own `Connection`
 * names (RFC 9110 §7.6.1), which {@link connectionHeaders} adds.
 *
 * `host` is the important one: forwarded unchanged it names the API process, and
 * an upstream doing any virtual-host routing would answer for the wrong service.
 * `expect` has been answered here: this process sent the `100 Continue`.
 */
const HOP_BY_HOP = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "expect",
    "host"
];

/** The headers of one message that stay on its connection, in lower case. */
function connectionHeaders(connection: string | null | undefined): Set<string> {
    const named = (connection ?? "").split(",").map(name => name.trim().toLowerCase()).filter(Boolean);
    return new Set([...HOP_BY_HOP, ...named]);
}

/**
 * How long an idle connection to the upstream is kept. Below the five seconds
 * a Node server keeps one, so a request is not sent down a connection the
 * upstream is closing.
 */
const IDLE_SOCKET_MS = 4_000;

/** How long opening a connection to the upstream may take. */
const CONNECT_TIMEOUT_MS = 10_000;

export interface FunctionsProxyOptions {
    /** Base URL of the process serving the functions, e.g. `http://functions:8080`. */
    upstream: string;
    /**
     * The mount path being forwarded, e.g. `/api/functions`. Omitted, it is the
     * `mountPath` the functions group recorded for the request — the path the
     * application mounted it at — so the upstream is asked for the same path.
     */
    basePath?: string;
}

/**
 * A router that forwards everything under its mount point to `upstream`.
 *
 * Method, path, query string, body and headers travel verbatim, both ways, with
 * two deliberate exceptions:
 *
 * 1. Hop-by-hop headers are dropped ({@link HOP_BY_HOP}).
 * 2. `X-Forwarded-For` gains the address this process saw the request come from.
 *    This is not decoration — the upstream's rate limiters and the auth routes'
 *    IP logging read that chain, and without the append every forwarded request
 *    arrives from one address: the API pod's. Every caller would share a single
 *    rate-limit bucket and every login would be logged from the same IP.
 *
 *    **The upstream must therefore count one more proxy hop than the API process
 *    does.** `TRUSTED_PROXY_HOPS` on the functions process is the API's value
 *    plus one. Left unset it defaults to 0, and the upstream falls back to the
 *    socket address — again, the API pod's — which is safe but useless.
 *
 * `node:http` rather than `fetch`, because `fetch` is a client and not a hop: it
 * gives up on a response that is silent for 300 seconds, however long the
 * function may run, decodes the body, and adds headers the caller never sent.
 * How long a function may take is the upstream's to decide, and it answers its
 * own 504.
 */
export function createFunctionsProxy(options: FunctionsProxyOptions): Hono<HonoEnv> {
    const router = new Hono<HonoEnv>();
    // Trailing slash trimmed once, here: joining it per request is how a proxy
    // ends up asking for `//functions/x`, which some servers route and some 404.
    const upstream = options.upstream.replace(/\/+$/, "");
    // The Agent unrefs its idle sockets, so neither holds the process open.
    const agents: UpstreamAgents = {
        http: new http.Agent({
            keepAlive: true,
            timeout: IDLE_SOCKET_MS
        }),
        https: new https.Agent({
            keepAlive: true,
            timeout: IDLE_SOCKET_MS
        })
    };

    router.all("/*", async (c) => {
        const incoming = new URL(c.req.url);
        const basePath = options.basePath ?? c.get("mountPath") ?? "";
        // The path *below* the mount point. Hono gives the full request path, so
        // taking the suffix is what keeps the upstream's own mount identical:
        // `/api/functions/send-invoice` here becomes `/api/functions/send-invoice`
        // there, not `/api/functions/api/functions/send-invoice`.
        const suffix = incoming.pathname.startsWith(basePath)
            ? incoming.pathname.slice(basePath.length)
            : incoming.pathname;
        const target = `${upstream}${basePath}${suffix}${incoming.search}`;

        const headers = new Headers();
        const dropped = connectionHeaders(c.req.header("connection"));
        for (const [name, value] of c.req.raw.headers) {
            // `content-length` is recomputed from the body actually sent: a
            // stale value is a hang or a truncation.
            if (!dropped.has(name) && name !== "content-length") headers.set(name, value);
        }

        const seenFrom = socketAddress(c);
        if (seenFrom) {
            const chain = c.req.header("x-forwarded-for");
            headers.set("x-forwarded-for", chain ? `${chain}, ${seenFrom}` : seenFrom);
        }

        const { signal } = c.req.raw;
        const bodiless = c.req.method === "GET" || c.req.method === "HEAD" || c.req.header("content-length") === "0";
        try {
            return await forward(new URL(target), {
                method: c.req.method,
                headers,
                // GET and HEAD may not carry one; everything else streams
                // through rather than being buffered, so a large upload does not
                // have to fit in this process's memory on its way past.
                body: bodiless ? null : c.req.raw.body,
                // The caller hanging up ends the function's request too, before
                // it answered or in the middle of its answer.
                signal
            }, agents);
        } catch (err) {
            // The caller left, so there is nobody to answer and nothing wrong
            // with the upstream. 499 is what a proxy's access log calls that.
            if (signal.aborted) return new Response(null, { status: 499 });
            // The upstream being down is an infrastructure fact, not a bug in
            // the caller's request, and 502 is the one status that says so.
            // Named explicitly in the body because the alternative — a generic
            // 500 from the API process — sends people reading the wrong logs.
            logger.error("Functions upstream unreachable", {
                upstream,
                path: incoming.pathname,
                error: err instanceof Error ? err : new Error(String(err))
            });
            // Through the error handler, so it is the envelope every other
            // failure answers — with the request id that ties it to the line
            // above. Built by hand, it carried none.
            return errorHandler(new ApiError(
                502,
                "FUNCTIONS_UPSTREAM_UNREACHABLE",
                "The process serving custom functions could not be reached from this one."
            ), c);
        }
    });

    return router;
}

interface UpstreamAgents {
    http: http.Agent;
    https: https.Agent;
}

interface ForwardedRequest {
    method: string;
    headers: Headers;
    body: ReadableStream<Uint8Array> | null;
    signal: AbortSignal;
}

/** Send one request to the upstream; resolves when its response headers arrive. */
function forward(target: URL, init: ForwardedRequest, agents: UpstreamAgents): Promise<Response> {
    return new Promise((resolve, reject) => {
        const secure = target.protocol === "https:";
        const request = (secure ? https : http).request(target, {
            method: init.method,
            agent: secure ? agents.https : agents.http,
            signal: init.signal
        });
        for (const [name, value] of init.headers) request.setHeader(name, value);

        request.on("error", reject);
        request.on("socket", (socket) => {
            if (!socket.connecting) return;
            const timer = setTimeout(() => {
                request.destroy(new Error(`No connection to the upstream after ${CONNECT_TIMEOUT_MS}ms`));
            }, CONNECT_TIMEOUT_MS);
            const settled = () => clearTimeout(timer);
            socket.once(secure ? "secureConnect" : "connect", settled);
            socket.once("close", settled);
        });
        request.on("response", (response) => {
            try {
                resolve(toResponse(response, init.method));
            } catch (error) {
                // A status `Response` cannot carry.
                response.destroy();
                reject(error);
            }
        });

        if (!init.body) {
            request.end();
            return;
        }
        // Said outright: for a DELETE or an OPTIONS Node assumes there is no
        // body, and would send this one without framing it.
        request.setHeader("transfer-encoding", "chunked");
        // `Request.body` is typed by lib.dom and `fromWeb` by node:stream/web:
        // one class at runtime.
        const body = Readable.fromWeb(init.body as NodeReadableStream<Uint8Array>);
        body.on("error", (error) => request.destroy(error));
        request.on("close", () => body.destroy());
        body.pipe(request);
    });
}

/** The statuses that never have a body, which `Response` refuses one for. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/** The upstream's response as this process's own, its body streaming through as it was encoded. */
function toResponse(upstream: http.IncomingMessage, method: string): Response {
    const status = upstream.statusCode ?? 502;
    const hasBody = method !== "HEAD" && !NULL_BODY_STATUSES.has(status);
    const init: ResponseInit = {
        status,
        statusText: upstream.statusMessage,
        headers: responseHeaders(upstream, hasBody)
    };
    if (!hasBody) {
        upstream.resume();
        return new Response(null, init);
    }
    return new Response(webStream(upstream), init);
}

/** Response headers, minus the ones that describe the upstream's connection. */
function responseHeaders(upstream: http.IncomingMessage, hasBody: boolean): Headers {
    const out = new Headers();
    const dropped = connectionHeaders(upstream.headers.connection);
    // The raw pairs, and `append`: each `Set-Cookie` is its own header, and a
    // sign-in setting a session and a CSRF cookie has to deliver both.
    for (let i = 0; i < upstream.rawHeaders.length; i += 2) {
        const name = upstream.rawHeaders[i];
        if (!dropped.has(name.toLowerCase())) out.append(name, upstream.rawHeaders[i + 1]);
    }
    // A body the upstream streams without compressing it stays marked as a
    // stream, as the function marked it: without that, this process's own
    // compression holds it back until it has enough to compress.
    if (hasBody && !out.has("content-encoding") && upstream.headers["transfer-encoding"]) {
        out.set("transfer-encoding", "chunked");
    }
    return out;
}

/** The address this process saw, or undefined on a runtime that cannot say. */
function socketAddress(c: Context<HonoEnv>): string | undefined {
    try {
        return getConnInfo(c).remote.address;
    } catch {
        return undefined;
    }
}
