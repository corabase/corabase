import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";

/** What the store does with the requests it gets. */
export type S3Mode =
    | "ok"
    /** Accepts the request and never answers. */
    | "hang"
    /** Answers every request 503, as an overloaded S3 does. */
    | "slow-down";

/** An S3 of path-style URLs over real sockets, which can be made to fail as a real one does. */
export interface FaultyS3 {
    endpoint: string;
    mode: S3Mode;
    objects: Map<string, Buffer>;
    /** Multipart uploads begun and neither completed nor aborted. */
    pending: Map<string, Buffer[]>;
    /** Requests received and not yet over. */
    open(): number;
    /** Requests received so far, as `METHOD key`. */
    requests: string[];
    /** Milliseconds between the 64 KiB pieces of a download's body. */
    pace: number;
    /** Milliseconds a request waits for its answer once its body is in. */
    answerAfter: number;
    /** Milliseconds joining the parts of an upload takes, during which nothing is said. */
    joinFor: number;
    close(): Promise<void>;
}

const md5 = (bytes: Buffer): string => crypto.createHash("md5").update(bytes).digest("hex");

export async function faultyS3(): Promise<FaultyS3> {
    const running = new Set<http.IncomingMessage>();
    const sockets = new Set<Socket>();
    const etags = new Map<string, string>();
    let uploads = 0;

    const server = http.createServer((req, res) => {
        running.add(req);
        res.on("close", () => running.delete(req));
        req.on("error", () => undefined);
        const url = new URL(req.url ?? "/", "http://s3.test");
        const key = decodeURIComponent(url.pathname.split("/").slice(2).join("/"));
        store.requests.push(`${req.method} ${key}`);

        if (store.mode === "hang") {
            req.resume();
            return;
        }
        if (store.mode === "slow-down") {
            req.resume();
            res.writeHead(503, { "content-type": "application/xml" });
            res.end("<Error><Code>SlowDown</Code><Message>Reduce your request rate. host internal-7</Message></Error>");
            return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => { chunks.push(chunk); });
        req.on("end", async () => {
            if (store.answerAfter > 0) await new Promise(resolve => setTimeout(resolve, store.answerAfter));
            const body = Buffer.concat(chunks);
            const uploadId = url.searchParams.get("uploadId");
            if (req.method === "POST" && url.searchParams.has("uploads")) {
                const id = `u${++uploads}`;
                store.pending.set(id, []);
                res.end(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
            } else if (uploadId && req.method === "PUT") {
                (store.pending.get(uploadId) ?? [])[Number(url.searchParams.get("partNumber")) - 1] = body;
                res.setHeader("etag", `"${md5(body)}"`);
                res.end();
            } else if (uploadId && req.method === "POST") {
                const parts = store.pending.get(uploadId);
                if (!parts) {
                    res.writeHead(404, { "content-type": "application/xml" });
                    res.end("<Error><Code>NoSuchUpload</Code><Message>none</Message></Error>");
                    return;
                }
                if (store.joinFor > 0) await new Promise(resolve => setTimeout(resolve, store.joinFor));
                if (store.pending.delete(uploadId)) {
                    store.objects.set(key, Buffer.concat(parts));
                    etags.set(key, `"${md5(Buffer.concat(parts.map(part => crypto.createHash("md5").update(part).digest())))}-${parts.length}"`);
                }
                res.end("<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>");
            } else if (req.method === "DELETE") {
                if (uploadId) store.pending.delete(uploadId);
                else store.objects.delete(key);
                res.writeHead(204).end();
            } else if (req.method === "PUT") {
                store.objects.set(key, body);
                res.setHeader("etag", "\"x\"");
                res.end();
            } else {
                void answerRead(req, res, key);
            }
        });
    });

    async function answerRead(req: http.IncomingMessage, res: http.ServerResponse, key: string): Promise<void> {
        const object = store.objects.get(key);
        if (!object) {
            res.writeHead(404, { "content-type": "application/xml" });
            res.end(req.method === "HEAD" ? undefined : "<Error><Code>NoSuchKey</Code><Message>none</Message></Error>");
            return;
        }
        res.writeHead(200, {
            "content-type": key.endsWith(".png") ? "image/png" : "application/octet-stream",
            "content-length": object.length,
            etag: etags.get(key) ?? "\"x\"",
            "last-modified": new Date(0).toUTCString()
        });
        if (req.method === "HEAD") {
            res.end();
            return;
        }
        let flows = () => {};
        res.on("drain", () => flows());
        res.on("close", () => flows());
        for (let at = 0; at < object.length && !res.destroyed; at += 64 * 1024) {
            const flowing = res.write(object.subarray(at, at + 64 * 1024));
            if (!flowing) await new Promise<void>(resolve => { flows = resolve; });
            if (store.pace > 0) await new Promise(resolve => setTimeout(resolve, store.pace));
        }
        res.end();
    }

    server.on("connection", socket => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => undefined);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;

    const store: FaultyS3 = {
        endpoint: `http://127.0.0.1:${address.port}`,
        mode: "ok",
        objects: new Map(),
        pending: new Map(),
        requests: [],
        pace: 0,
        answerAfter: 0,
        joinFor: 0,
        open: () => running.size,
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    };
    return store;
}

/** Wait until `condition` holds, or fail saying what did not happen. */
export async function eventually(what: string, condition: () => boolean, withinMs = 30_000): Promise<void> {
    const until = Date.now() + withinMs;
    while (!condition()) {
        if (Date.now() > until) throw new Error(`Still not true after ${withinMs} ms: ${what}`);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}
