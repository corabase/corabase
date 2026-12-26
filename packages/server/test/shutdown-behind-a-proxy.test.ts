/**
 * A request a proxy sends on a connection it kept open is answered, not reset:
 * neither while the server stops nor because the connection was idle for longer
 * than Node's five seconds.
 */
import http, { type ServerResponse } from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { getRequestListener } from "@hono/node-server";
import { createRuntimeHttpServer } from "../src/boot/http-server";
import { createShutdown, drainHttpServer } from "../src/init/shutdown";

/** What the proxies this is deployed behind keep an idle connection for, at most: Caddy's. */
const PROXY_IDLE_MS = 120_000;

/** TLS without a certificate, so that no key is kept here. */
const TLS = { ciphers: "AECDH-AES128-SHA:@SECLEVEL=0", maxVersion: "TLSv1.2" } as const;

let server: http.Server;
let sockets: net.Socket[];
let secure: https.Server | undefined;
const env = process.env.NODE_ENV;

beforeEach(async () => {
    sockets = [];
    server = createRuntimeHttpServer(getRequestListener(() => new Response("ok")));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
});
afterEach(() => {
    process.env.NODE_ENV = env;
    for (const socket of sockets) socket.destroy();
    for (const open of [server, secure]) {
        open?.closeAllConnections();
        open?.close();
    }
    secure = undefined;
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

    it("is answered as an https server of the app's own stops", async () => {
        process.env.NODE_ENV = "production";
        const own = secure = https.createServer(TLS, (_request, response) => { response.end("ok"); });
        await new Promise<void>(resolve => own.listen(0, "127.0.0.1", resolve));
        const agent = new https.Agent({ keepAlive: true, maxSockets: 1, rejectUnauthorized: false, ...TLS });
        const ask = () => new Promise<string>((resolve, reject) => {
            const { port } = own.address() as AddressInfo;
            https.request({ agent, host: "127.0.0.1", port, method: "POST" }, response => {
                response.resume().on("end", () => resolve(`${response.statusCode} ${response.headers.connection}`));
            }).on("error", reject).end("hi");
        });
        expect(await ask()).toBe("200 keep-alive");

        const stopped = createShutdown({ server: own, realtimeServices: {} })(10_000);

        expect(await ask()).toBe("200 close");
        await stopped;
    });

    it("outlives the proxy's own idle limit", () => {
        expect(server.keepAliveTimeout).toBeGreaterThan(PROXY_IDLE_MS);
    });
});

describe("an answer a slow client is still reading", () => {
    // Far more than the system takes off Node's hands: most of it waits in the process.
    const answer = Buffer.alloc(20_000_000, "a");
    const stops = {
        "the backend's shutdown": () => createShutdown({ server, realtimeServices: {} })(20_000),
        "the static runtime's": () => drainHttpServer(server)
    };

    beforeEach(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
        server = createRuntimeHttpServer((_request, response) => { response.end(answer); });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    });

    /** A client that has the start of the answer, and reads on when told. */
    async function reader() {
        const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
        sockets.push(socket);
        socket.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
        await new Promise<void>(resolve => socket.once("readable", () => resolve()));
        let bytes = 0;
        return () => new Promise<number>(resolve => {
            socket.on("error", () => undefined).on("close", () => resolve(bytes));
            socket.on("data", chunk => { bytes += chunk.length; });
        });
    }

    it.each(Object.entries(stops))("reaches it whole: %s", async (_name, stop) => {
        const readOn = await reader();
        const stopped = stop();
        // Several sweeps of the idle connections, while this one waits for its client.
        await new Promise<void>(resolve => { setTimeout(resolve, 400); });

        expect(await readOn()).toBeGreaterThan(answer.length);
        await stopped;
    });

    it("does not hold the shutdown to its force timer when the client has stopped reading", async () => {
        await reader();
        let forced = false;
        const force = server.closeAllConnections.bind(server);
        server.closeAllConnections = () => { forced = true; force(); };

        await createShutdown({ server, realtimeServices: {} })(12_000);

        expect(forced).toBe(false);
    }, 20_000);
});

it("a second stop of the static runtime waits for the request the first is finishing", async () => {
    const asked = new Promise<ServerResponse>(resolve => {
        server.removeAllListeners("request").on("request", (_request, response) => resolve(response));
    });
    void connection().ask();
    const response = await asked;

    const order: string[] = [];
    const first = drainHttpServer(server).then(() => order.push("first"));
    const second = drainHttpServer(server).then(() => order.push("second"));
    await new Promise<void>(resolve => setImmediate(resolve));
    response.end("ok", () => order.push("answered"));
    await Promise.all([first, second]);

    expect(order[0]).toBe("answered");
});
