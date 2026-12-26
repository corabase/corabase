/**
 * How long a Node process that uses realtime lives.
 *
 * As long as something is listened to or joined, through an outage too; with
 * nothing held, or after `disconnect()`, it ends by itself. On Node 22 a
 * refused dial leaves a socket that holds nothing and never closes, so during
 * an outage the client's own timers are all there is.
 *
 * Asked of a real process, with no IPC channel: that would keep it alive
 * whatever the client did. Fake timers and a test runner's own handles hide
 * the same.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";

const PACKAGE = resolve(__dirname, "..");
const BUILD = `
    import { build } from "vite";
    const [root, dir] = process.argv.slice(1);
    const source = (name) => ({ find: "@corabase/" + name, replacement: root + "/../" + name + "/src/index.ts" });
    await build({
        configFile: false, logLevel: "error", root: dir,
        resolve: { alias: ["client", "common", "types", "utils"].map(source) },
        ssr: { noExternal: true },
        build: { ssr: dir + "/app.ts", outDir: dir + "/out", rollupOptions: { output: { entryFileNames: "app.mjs" } } }
    });
`;
const APP = `
    import { createCorabaseClient } from "@corabase/client";
    const [port, what] = process.argv.slice(2);
    const client = createCorabaseClient({ baseUrl: "http://127.0.0.1:" + port, anonymous: true });
    const channel = client.realtime.channel("room");
    console.error = console.warn = () => {};
    let refused = 0;
    let stop = () => {};
    client.ws.on("error", () => {
        console.log("refused");
        if (what.startsWith("let go of") && ++refused === 2) { stop(); console.log("nothing held"); }
    });
    client.ws.onStateChange((state) => {
        console.log(state);
        if (state === "connected") client.ws.disconnect();
    });
    if (what.includes("channel")) {
        void channel.join();
        stop = () => void channel.leave();
    } else stop = client.data.table("notes").listen({}, () => {}, () => {});
`;

describe("a process that only uses realtime", () => {
    let dir: string;
    let server: Server | undefined;
    let app: ChildProcess | undefined;

    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), "corabase-realtime-process-"));
        await writeFile(join(dir, "app.ts"), APP);
        await promisify(execFile)(process.execPath, ["--input-type=module", "-e", BUILD, PACKAGE, dir], { cwd: PACKAGE });
    }, 60_000);
    afterEach(async () => {
        app?.kill("SIGKILL");
        await new Promise<void>((done) => server?.listening ? server.close(() => done()) : done());
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    const listen = async (port = 0) => {
        server = createServer();
        const sockets = new WebSocketServer({ server });
        await new Promise<void>((done) => server!.listen(port, "127.0.0.1", done));
        return { port: (server.address() as AddressInfo).port, sockets };
    };
    /** A port nothing listens on. */
    const freePort = async () => {
        const { port } = await listen();
        await new Promise<void>((done) => server!.close(() => done()));
        return port;
    };
    const run = (port: number, what: string) => {
        const said: string[] = [];
        const process_ = app = spawn(process.execPath, [join(dir, "out", "app.mjs"), String(port), what], { stdio: ["ignore", "pipe", "inherit"] });
        const ended = new Promise<number | null>((done) => { process_.once("exit", done); });
        process_.stdout.on("data", (chunk: Buffer) => { said.push(...chunk.toString().trim().split("\n")); });
        const until = async (word: string, times = 1) => {
            const deadline = Date.now() + 20_000;
            while (said.filter((each) => each === word).length < times) {
                if (process_.exitCode !== null) throw new Error(`It ended (${process_.exitCode}) after: ${said.join(", ")}`);
                if (Date.now() > deadline) throw new Error(`Nothing but: ${said.join(", ")}`);
                await new Promise((next) => setTimeout(next, 20));
            }
        };
        return { ended, until };
    };
    const within = (ms: number, ended: Promise<number | null>) =>
        Promise.race([ended, new Promise<string>((done) => setTimeout(() => done("still alive"), ms).unref())]);

    it.each(["listener", "channel"])("goes on dialling through an outage for a %s, and ends after disconnect()", async (what) => {
        const port = await freePort();
        const { ended, until } = run(port, what);
        await until("refused", 2);
        const { sockets } = await listen(port);
        await until("connected");
        expect(await within(5_000, ended)).toBe(0);
        sockets.close();
    }, 60_000);

    it.each(["listener", "channel"])("ends once its last %s is gone, without waiting for the next dial", async (what) => {
        const { ended, until } = run(await freePort(), `let go of the ${what}`);
        await until("nothing held");
        expect(await within(1_500, ended)).toBe(0);
    }, 60_000);
});
