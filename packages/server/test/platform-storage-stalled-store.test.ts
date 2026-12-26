/** @jest-environment node */
/**
 * Platform storage against an object store that accepts a call and goes
 * silent, over real sockets: the call ends after the idle limit, wherever the
 * silence begins, and a transfer that is only slow is left alone.
 */
import http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PlatformStorageController } from "../src/storage/PlatformStorageController";
import { STORE_LIMITS } from "../src/storage/store-calls";

const limits = { ...STORE_LIMITS };
const BROKER = "http://broker.test";
const MEGABYTE = 1024 * 1024;

let store: http.Server;
let answer: http.RequestListener;
let controller: PlatformStorageController;
let lengths: (string | undefined)[];
/** What takes an upload, in place of the store. */
let put: ((init: RequestInit) => Promise<Response>) | undefined;

beforeEach(async () => {
    lengths = [];
    put = undefined;
    store = http.createServer((request, response) => {
        lengths.push(request.headers["content-length"]);
        answer(request, response);
    });
    await new Promise<void>(resolve => store.listen(0, "127.0.0.1", resolve));
    const address = store.address();
    const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const methods: Record<string, string> = { put: "PUT", get: "GET", head: "HEAD", list: "GET", delete: "DELETE" };
    const viaBroker: typeof fetch = async (input, init) => {
        const url = String(input);
        if (!url.startsWith(BROKER)) return put && init?.method === "PUT" ? put(init) : fetch(url, init);
        const { ops }: { ops: { op: string; contentLength?: number }[] } = JSON.parse(String(init?.body));
        return Response.json({
            results: ops.map(op => ({
                ok: true, method: methods[op.op], url: `${origin}/${op.op}`, expiresIn: 3600,
                headers: op.contentLength === undefined ? {} : { "content-length": String(op.contentLength) }
            }))
        });
    };
    controller = new PlatformStorageController(
        { type: "platform", brokerUrl: BROKER, projectId: "p", serviceKey: "k", source: "(default)" },
        { fetch: viaBroker }
    );
    STORE_LIMITS.idleMs = 300;
});

afterEach(async () => {
    Object.assign(STORE_LIMITS, limits);
    store.closeAllConnections();
    await new Promise(resolve => store.close(resolve));
});

const unavailable = { statusCode: 503, code: "STORAGE_UNAVAILABLE" };
const file = (bytes: number) => new File([new Uint8Array(bytes)], "a.bin");
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** `work`, or a failure that says it is still waiting. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("still waiting")), ms); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

describe("platform storage and a store that goes silent", () => {
    it.each<[string, () => Promise<unknown>]>([
        ["an upload", () => controller.putObject({ file: file(10), key: "a.bin" })],
        ["a read", () => controller.getObject("a.bin")],
        ["a listing", () => controller.listObjects("")],
        ["a delete", () => controller.deleteObject("a.bin")]
    ])("gives up %s that is never answered", async (_name, call) => {
        answer = () => undefined;
        await expect(within(3_000, call())).rejects.toMatchObject(unavailable);
    });

    it("gives up an upload the store stops reading", async () => {
        answer = request => { request.pause(); };
        await expect(within(3_000, controller.putObject({ file: file(8 * MEGABYTE), key: "a.bin" }))).rejects.toMatchObject(unavailable);
    });

    it("gives up a file whose bytes stop coming", async () => {
        answer = (_request, response) => {
            response.writeHead(200, { "content-length": "100" });
            response.write("half");
        };
        await expect(within(3_000, controller.getObject("a.bin"))).rejects.toMatchObject(unavailable);
        const streamed = await controller.getObjectStream("a.bin");
        await expect(within(3_000, new Response(streamed?.stream).text())).rejects.toMatchObject(unavailable);
    });
});

describe("platform storage and a transfer that is only slow", () => {
    // Nothing here goes silent: a busy machine must not look as if it did.
    beforeEach(() => { STORE_LIMITS.idleMs = 10_000; });

    it("reads a file that takes several times the limit", async () => {
        STORE_LIMITS.idleMs = 1_000;
        answer = async (_request, response) => {
            response.writeHead(200, { "content-length": "10" });
            for (let i = 0; i < 10; i++) {
                response.write("x");
                await wait(250);
            }
            response.end();
        };
        const read = await controller.getObject("a.bin");
        expect(await read?.text()).toBe("xxxxxxxxxx");
    });

    it("waits for a reader that pauses for longer than the limit", async () => {
        STORE_LIMITS.idleMs = 1_000;
        answer = (_request, response) => { response.end(Buffer.alloc(4 * MEGABYTE)); };
        const reader = (await controller.getObjectStream("a.bin"))?.stream.getReader();
        let bytes = (await reader?.read())?.value?.byteLength ?? 0;
        await wait(2_500);
        for (let next = await reader?.read(); next?.value; next = await reader?.read()) bytes += next.value.byteLength;
        expect(bytes).toBe(4 * MEGABYTE);
    });

    it("sends an upload with its length", async () => {
        let received = 0;
        answer = async (request, response) => {
            for await (const chunk of request) if (chunk instanceof Buffer) received += chunk.byteLength;
            response.end();
        };
        await controller.putObject({ file: file(8 * MEGABYTE), key: "a.bin" });
        expect(received).toBe(8 * MEGABYTE);
        expect(lengths).toEqual([String(8 * MEGABYTE)]);
    });

    // Not over a socket: Linux holds megabytes of an upload on the way, so the
    // last piece is handed over long before a slow store has read it.
    it("sends an upload that is taken slowly, though it takes several times the limit", async () => {
        STORE_LIMITS.idleMs = 1_000;
        let received = 0;
        put = async init => {
            if (!(init.body instanceof ReadableStream)) throw new Error("not sent in pieces");
            for await (const chunk of init.body) {
                init.signal?.throwIfAborted();
                received += chunk.byteLength;
                if (received % (256 * 1024) === 0) await wait(80);
            }
            init.signal?.throwIfAborted();
            return new Response(null);
        };
        const started = Date.now();
        await controller.putObject({ file: file(8 * MEGABYTE), key: "a.bin" });
        expect(Date.now() - started).toBeGreaterThan(2 * STORE_LIMITS.idleMs);
        expect(received).toBe(8 * MEGABYTE);
    });

    it("sends an empty file, and hears a refusal that comes before the bytes are read", async () => {
        answer = (request, response) => { request.resume(); request.on("end", () => response.end()); };
        await controller.putObject({ file: file(0), key: "a.bin" });
        expect(lengths).toEqual(["0"]);

        answer = (_request, response) => { response.writeHead(400); response.end("<Error><Code>Forced</Code></Error>"); };
        await expect(controller.putObject({ file: file(8 * MEGABYTE), key: "a.bin" })).rejects.toMatchObject({ code: "STORAGE_PROVIDER_ERROR" });
    });
});
