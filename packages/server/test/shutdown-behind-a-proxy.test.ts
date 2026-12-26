/**
 * A request a proxy sends on a connection it kept open is answered, not reset:
 * neither while the server stops nor because the connection was idle for longer
 * than Node's five seconds.
 */
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { getRequestListener } from "@hono/node-server";
import { createRuntimeHttpServer } from "../src/boot/http-server";
import { createShutdown } from "../src/init/shutdown";

/** What the proxies this is deployed behind keep an idle connection for, at most: Caddy's. */
const PROXY_IDLE_MS = 120_000;

let server: http.Server;
let sockets: net.Socket[];
const env = process.env.NODE_ENV;

beforeEach(async () => {
    sockets = [];
    server = createRuntimeHttpServer(getRequestListener(() => new Response("ok")));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
});
afterEach(() => {
    process.env.NODE_ENV = env;
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
});

/** A connection of a proxy's: `ask` resolves with the answer, or with what the reset left of one. */
function connection() {
    const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    sockets.push(socket);
    let received = "";
    let settle = () => {};
    socket.on("error", () => undefined);
    socket.on("close", () => settle());
    socket.on("data", chunk => {
        received += String(chunk);
        if (received.endsWith("0\r\n\r\n") || received.endsWith("\r\n\r\nok")) settle();
    });
    return {
        ask: () => new Promise<string>(resolve => {
            received = "";
            settle = () => resolve(received);
            socket.write("POST /x HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\nhi");
        })
    };
}

describe("a connection a proxy keeps open", () => {
    it("is answered as the server stops, and told to close", async () => {
        process.env.NODE_ENV = "production";
        const proxy = connection();
        expect(await proxy.ask()).toContain("200 OK");

        const stopped = createShutdown({ server, realtimeServices: {} })(10_000);
        const answer = await proxy.ask();

        expect(answer).toContain("200 OK");
        expect(answer.toLowerCase()).toContain("connection: close");
        await stopped;
        expect(server.listening).toBe(false);
    });

    it("does not hold a server that stops for as long as it may stay idle", async () => {
        process.env.NODE_ENV = "production";
        expect(await connection().ask()).toContain("200 OK");

        await createShutdown({ server, realtimeServices: {} })(10_000);

        expect(server.listening).toBe(false);
    });

    it("outlives the proxy's own idle limit", () => {
        expect(server.keepAliveTimeout).toBeGreaterThan(PROXY_IDLE_MS);
    });
});
