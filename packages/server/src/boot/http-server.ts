import { createServer, type RequestListener, type Server, type ServerResponse } from "http";
import { watchConnections } from "../init/shutdown";
import { logger } from "../utils/logger";

/**
 * The largest request line plus headers the runtime accepts, in bytes.
 *
 * Node's default is 16 KB, and a request over it is answered 431 before any
 * route sees it. The data API's own parameters reach that: a vector search
 * carries its embedding as a JSON array in `?vector=`, and 768 dimensions of it
 * are 16.7 KB of URL, 1,536 are 33 KB. 64 KB lets the common embedding sizes
 * through up to 1,536 dimensions.
 *
 * A stopgap, not the fix. The proxy in front of most deployments has its own
 * ceiling (nginx's is 8 KB) that no setting here moves, and 3,072 dimensions
 * are 67 KB. `POST /api/data/<collection>/query` carries the same parameters in
 * a body, and the SDK sends a vector search that way; this is for the URL a
 * person or another client builds by hand.
 *
 * Not higher, because the bound is what it costs to hold a connection that is
 * still sending its headers — the reason Node lowered it from 80 KB in 2018.
 */
export const RUNTIME_MAX_HEADER_SIZE = 64 * 1024;

/**
 * How long a client may take nothing of an answer that waits for it.
 *
 * Node waits for ever: a client that opened a list and stopped reading kept
 * the whole answer in memory for as long as its connection stood, and 200 of
 * them at 2 MB each held 430 MB. A quarter of an hour is what Linux allows a
 * peer that stopped answering at all, and far more than the proxies in front
 * of most deployments do (nginx: a minute).
 */
export const STALLED_READER_MS = 15 * 60 * 1000;

/**
 * End the connection of `response` once its client has taken nothing for `ms`
 * while bytes wait for it.
 *
 * Only then: a slow download is one that takes something, however little, and
 * a live stream with nothing to send, or a handler still at work, has nothing
 * waiting. Node's own idle timeout tells the first apart, by asking the
 * connection how much it still holds; the rest is asked here.
 */
function endWhenNobodyReads(response: ServerResponse, ms: number): void {
    const { socket } = response;
    if (!socket) {
        // Asked for while the answer before it was being made: it gets the connection after that one.
        response.once("socket", () => endWhenNobodyReads(response, ms));
        return;
    }
    response.setTimeout(ms, () => {
        if (socket.writableLength === 0) {
            socket.setTimeout(ms);
            return;
        }
        logger.info(`[HTTP] Closed a connection whose client read nothing for ${Math.round(ms / 1000)} s`, { waitingBytes: socket.writableLength });
        socket.destroy();
    });
}

/**
 * How long a connection may stay idle between two requests.
 *
 * Node's default is five seconds, and the proxies in front keep theirs far
 * longer: nginx and AWS's balancer a minute, Traefik a minute and a half, Caddy
 * two. The side that closes first has to be the one that sends. When it is this
 * one, a request sent as it closes is reset, and a proxy does not repeat a
 * POST: now and then, on a quiet server, a caller got a 502.
 */
export const IDLE_CONNECTION_MS = 130 * 1000;

/** The runtime's HTTP server, with the bounds above. */
export function createRuntimeHttpServer(listener: RequestListener, stalledReaderMs = STALLED_READER_MS): Server {
    const server = createServer({ keepAliveTimeout: IDLE_CONNECTION_MS, maxHeaderSize: RUNTIME_MAX_HEADER_SIZE }, (request, response) => {
        endWhenNobodyReads(response, stalledReaderMs);
        listener(request, response);
    });
    watchConnections(server);
    return server;
}
