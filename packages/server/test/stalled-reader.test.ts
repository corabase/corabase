/**
 * An answer its client stopped reading is not kept for ever, and nothing else
 * that takes long is touched: a slow download, a live stream, a slow handler.
 */
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRuntimeHttpServer, STALLED_READER_MS } from "../src/boot/http-server";
import { logger } from "../src/utils/logger";

const MS = 400;
const BIG = Buffer.alloc(8_000_000, "a");

let server: http.Server;
let clients: net.Socket[];
/** The server's end of the connection each path was asked on. */
let served: Map<string, net.Socket>;

/** One request on a connection of its own; nothing is read of the answer until asked for. */
async function ask(path: string) {
    const { port } = server.address() as AddressInfo;
    const client = net.connect(port, "127.0.0.1");
    clients.push(client);
    client.on("error", () => undefined);
    client.pause();
    client.write(`GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`);
    for (const end = Date.now() + 5000; !served.has(path) && Date.now() < end;) await sleep(5);
    return { client, served: served.get(path)! };
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
    jest.spyOn(logger, "info").mockImplementation(() => undefined);
    clients = [];
    served = new Map();
    server = createRuntimeHttpServer((request, response) => {
        served.set(request.url!, request.socket);
        if (request.url!.startsWith("/big")) response.end(BIG);
        else if (request.url === "/stream") response.write("data: 1\n\n");
        else if (request.url === "/late") setTimeout(() => response.end("late"), MS * 4);
        else response.end("ok");
    }, MS);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
    for (const client of clients) client.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    jest.restoreAllMocks();
});

describe("an answer nobody reads", () => {
    it("is let go of once its client has taken nothing for the whole time", async () => {
        const { served } = await ask("/big");
        expect(served.writableLength).toBeGreaterThan(1_000_000);
        await sleep(MS / 2);
        expect(served.destroyed).toBe(false);
        for (const end = Date.now() + 10_000; !served.destroyed && Date.now() < end;) await sleep(20);
        expect(served.destroyed).toBe(true);
        expect(served.writableLength).toBe(0);
    });

    it("reaches a client that takes a little at a time, though it takes many times as long", async () => {
        const { client, served } = await ask("/big-slowly");
        let taken = 0;
        const started = Date.now();
        while (Date.now() - started < MS * 6) {
            taken += (client.read(400_000) ?? client.read() ?? "").length;
            await sleep(MS / 5);
        }
        expect(served.destroyed).toBe(false);
        client.on("data", (chunk) => { taken += chunk.length; }).resume();
        for (const end = Date.now() + 10_000; taken < BIG.length && Date.now() < end;) await sleep(20);
        expect(taken).toBeGreaterThan(BIG.length);
    });

    it("is not a stream with nothing to send, nor a handler that takes its time", async () => {
        const [stream, late] = [await ask("/stream"), await ask("/late")];
        let answer = "";
        late.client.on("data", (chunk) => { answer += String(chunk); }).resume();
        stream.client.resume();
        await sleep(MS * 5);
        expect(stream.served.destroyed).toBe(false);
        expect(answer).toContain("late");
    });

    it("leaves a kept connection to Node, which closes it when idle and serves the next request on it", async () => {
        const { client, served } = await ask("/ok");
        let answers = "";
        client.on("data", (chunk) => { answers += String(chunk); }).resume();
        await sleep(MS * 2);
        client.write("GET /late HTTP/1.1\r\nHost: x\r\n\r\n");
        await sleep(MS * 5);
        expect(answers).toMatch(/ok.*late/s);
        expect(served.destroyed).toBe(false);
    });

    it("has a quarter of an hour", () => {
        expect(STALLED_READER_MS).toBe(900_000);
    });
});
