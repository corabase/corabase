/** @jest-environment node */
/**
 * An object store that stops answering, over real sockets: a hang used to
 * disable a storage source until the server restarted, because no call to it
 * had a time limit and none was cancelled with the request it was made for.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import sharp from "sharp";
import { S3StorageController } from "../src/storage/S3StorageController";
import { createStorageRoutes } from "../src/storage/routes";
import { STORE_LIMITS, storeUnavailableOr, withStoreSignal } from "../src/storage/store-calls";
import { eventually, faultyS3, type FaultyS3 } from "./helpers/faulty-s3";

const limits = { ...STORE_LIMITS };
let s3: FaultyS3;
let server: ServerType;
let base: string;
let scratch: string;
let controller: S3StorageController;
let storagePath: string | undefined;

beforeEach(async () => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "store-outage-"));
    storagePath = process.env.STORAGE_PATH;
    process.env.STORAGE_PATH = scratch;
    s3 = await faultyS3();
    controller = new S3StorageController({
        type: "s3", bucket: "files", region: "us-east-1", endpoint: s3.endpoint, forcePathStyle: true,
        accessKeyId: "test", secretAccessKey: "test"
    });
    const app = createStorageRoutes({ controller, requireAuth: false });
    await new Promise<void>(resolve => {
        server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => {
            base = `http://127.0.0.1:${info.port}`;
            resolve();
        });
    });
});

afterEach(async () => {
    Object.assign(STORE_LIMITS, limits);
    if (storagePath === undefined) delete process.env.STORAGE_PATH;
    else process.env.STORAGE_PATH = storagePath;
    if (server instanceof http.Server) server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await s3.close();
    fs.rmSync(scratch, { recursive: true, force: true });
});

function upload(key: string, bytes: number | Uint8Array<ArrayBuffer> = 10, signal?: AbortSignal): Promise<Response> {
    const form = new FormData();
    form.set("file", new File([typeof bytes === "number" ? new Uint8Array(bytes) : bytes], key));
    form.set("key", key);
    return fetch(`${base}/upload`, { method: "POST", body: form, signal });
}

describe("a store that hangs", () => {
    it("serves the next upload once it is back, however many were abandoned meanwhile", async () => {
        s3.mode = "hang";
        const client = new AbortController();
        const abandoned = Array.from({ length: 60 }, (_, i) => upload(`lost-${i}`, 10, client.signal).catch(() => undefined));
        await eventually("the store holds the uploads", () => s3.open() >= 50);
        client.abort();
        await Promise.all(abandoned);
        await eventually("no abandoned call is left open at the store", () => s3.open() === 0);

        s3.mode = "ok";
        const res = await upload("next");

        expect(res.status).toBe(201);
        expect(s3.objects.has("next")).toBe(true);
    });

    it("answers 503 STORAGE_UNAVAILABLE to a client that waits, once nothing has moved for the limit", async () => {
        STORE_LIMITS.idleMs = 150;
        s3.mode = "hang";

        const answers = await Promise.all([
            upload("a"), fetch(`${base}/file/a`), fetch(`${base}/metadata/a`), fetch(`${base}/list`),
            fetch(`${base}/file/a`, { method: "DELETE" })
        ]);

        for (const res of answers) {
            expect(res.status).toBe(503);
            expect(await res.json()).toMatchObject({ error: { code: "STORAGE_UNAVAILABLE" } });
        }
    });

    it.each([
        ["a download", () => fetchPath("/file/a")],
        ["a listing", () => fetchPath("/list")],
        ["metadata", () => fetchPath("/metadata/a")],
        ["a rendition", () => fetchPath("/file/a.png?width=10")]
    ])("ends %s whose client left", async (_name, ask) => {
        s3.mode = "hang";
        const { left, stop } = ask();
        await eventually("the store has the request", () => s3.open() === 1);
        stop();
        await left;

        await eventually("the store's request is over", () => s3.open() === 0);
    });

    it("leaves no parts behind when a multipart upload is abandoned", async () => {
        const client = new AbortController();
        const lost = withStoreSignal(client.signal, () => controller.putObject({
            file: new File([new Uint8Array(20 * 1024 * 1024)], "big"), key: "big"
        }));
        lost.catch(() => undefined);
        await eventually("the upload began", () => s3.pending.size === 1);
        client.abort();

        await expect(lost).rejects.toBeDefined();
        await eventually("the parts are gone", () => s3.pending.size === 0);
        expect(s3.objects.size).toBe(0);
    });
});

function fetchPath(where: string): { left: Promise<unknown>; stop: () => void } {
    const client = new AbortController();
    return { left: fetch(`${base}${where}`, { signal: client.signal }).catch(() => undefined), stop: () => client.abort() };
}

describe("a store that is only slow", () => {
    it("stores a large upload whose parts the provider joins without a word", async () => {
        STORE_LIMITS.idleMs = 1_000;
        s3.joinFor = 1_500;
        const bytes = 9 * 1024 * 1024;

        const answer = await upload("film.mp4", bytes);

        expect([answer.status, s3.objects.get("film.mp4")?.length]).toEqual([201, bytes]);
    });

    it("downloads for longer than the idle limit while bytes keep coming", async () => {
        STORE_LIMITS.idleMs = 1_000;
        s3.objects.set("film", Buffer.alloc(1024 * 1024, 7));
        s3.pace = 100;

        const res = await fetch(`${base}/file/film`);

        expect((await res.arrayBuffer()).byteLength).toBe(1024 * 1024);
    });

    it("does not cut a download whose reader pauses for longer than the idle limit", async () => {
        STORE_LIMITS.idleMs = 1_000;
        const size = 24 * 1024 * 1024;
        s3.objects.set("film", Buffer.alloc(size, 7));

        const res = await fetch(`${base}/file/film`);
        const reader = res.body!.getReader();
        let got = (await reader.read()).value!.byteLength;
        await new Promise(resolve => setTimeout(resolve, 2_500));
        for (let next = await reader.read(); !next.done; next = await reader.read()) got += next.value.byteLength;

        expect(got).toBe(size);
    });
});

describe("a rendition several clients wait for", () => {
    it("is made for the ones that stay when one leaves", async () => {
        const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "red" } }).png().toBuffer();
        s3.objects.set("a.png", png);
        s3.pace = 200;
        const first = fetchPath("/file/a.png?width=10");
        await eventually("the source is being read", () => s3.requests.includes("GET a.png"));
        const second = fetch(`${base}/file/a.png?width=10`);
        await eventually("the second has joined", () => s3.requests.filter(r => r === "HEAD a.png").length === 2);
        await new Promise(resolve => setTimeout(resolve, 30));
        first.stop();

        expect((await second).status).toBe(200);
        expect(s3.requests.filter(r => r === "GET a.png")).toHaveLength(1);
    });
});

describe("a store that refuses or drops", () => {
    it("answers 503 STORAGE_UNAVAILABLE for an overloaded store, and nothing of its own words", async () => {
        s3.mode = "slow-down";

        const res = await upload("a", 200_000);
        const body = await res.text();

        expect(res.status).toBe(503);
        expect(JSON.parse(body)).toMatchObject({ error: { code: "STORAGE_UNAVAILABLE" } });
        expect(body).not.toMatch(/internal-7|SlowDown/);
    });

    // The errors as each client raises them. Not over a socket: jest hands the
    // SDK an error of another realm, which it then does not recognise.
    it.each([
        ["a reset under the AWS SDK", Object.assign(new Error("read ECONNRESET"), { name: "TimeoutError", code: "ECONNRESET" })],
        ["a refused connection", Object.assign(new Error("connect ECONNREFUSED 10.0.0.4:9000"), { code: "ECONNREFUSED" })],
        ["a process with no file descriptor left", Object.assign(new Error("connect EMFILE 10.0.0.4:9000 - Local (undefined:undefined)"), { code: "EMFILE" })],
        ["S3's own 500", Object.assign(new Error("We encountered an internal error."), { name: "InternalError", $metadata: { httpStatusCode: 500 } })],
        ["Google's 503", Object.assign(new Error("backendError"), { code: 503 })],
        ["a failure inside fetch", new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }) })]
    ])("reads %s as the store being unavailable", (_name, error) => {
        const answer = storeUnavailableOr(error, "S3 bucket \"files\"");

        expect(answer).toMatchObject({ statusCode: 503, code: "STORAGE_UNAVAILABLE" });
        expect(answer instanceof Error && answer.message).not.toMatch(/ECONN|EMFILE|10\.0\.0\.4|backendError|internal error/);
    });

    it.each([
        ["a missing object", Object.assign(new Error("none"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } })],
        ["a bug of ours", new TypeError("x is undefined")]
    ])("leaves %s as it is", (_name, error) => {
        expect(storeUnavailableOr(error, "S3 bucket \"files\"")).toBe(error);
    });
});

describe("a resumable upload to a store that fails", () => {
    const create = (bytes: number) => fetch(`${base}/tus`, {
        method: "POST",
        headers: { "Upload-Length": String(bytes), "Upload-Metadata": `key ${Buffer.from("film").toString("base64")}` }
    }).then(res => `${base}${res.headers.get("location")}`);
    const patch = (at: string, body: Uint8Array<ArrayBuffer>, signal?: AbortSignal, offset = 0) => fetch(at, {
        method: "PATCH", body, signal,
        headers: { "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" }
    });

    it("keeps the bytes through a hang, and stores them when asked again", async () => {
        STORE_LIMITS.idleMs = 150;
        const at = await create(5);
        s3.mode = "hang";
        const failed = await patch(at, new Uint8Array([1, 2, 3, 4, 5]));
        expect(failed.status).toBe(503);
        expect(await failed.json()).toMatchObject({ error: { code: "STORAGE_UNAVAILABLE" } });

        s3.mode = "ok";
        const asked = await fetch(at, { method: "HEAD" });

        expect(asked.status).toBe(200);
        expect(asked.headers.get("upload-offset")).toBe("5");
        expect([...s3.objects.get("film")!]).toEqual([1, 2, 3, 4, 5]);
    });

    it("is stored though the client left before the answer, and says so when the client asks", async () => {
        s3.answerAfter = 300;
        const at = await create(5);
        const client = new AbortController();
        const lost = patch(at, new Uint8Array([1, 2, 3, 4, 5]), client.signal).catch(() => undefined);
        await eventually("the store has the bytes", () => s3.requests.includes("PUT film"));
        client.abort();
        await lost;
        await eventually("the object is stored", () => s3.objects.has("film"));
        await new Promise(resolve => setTimeout(resolve, 100));

        const asked = await fetch(at, { method: "HEAD" });

        expect(asked.status).toBe(200);
        expect(asked.headers.get("upload-offset")).toBe("5");
        expect(s3.requests.filter(r => r === "PUT film")).toHaveLength(1);
    });
});
