/**
 * A server that speaks enough of the Postgres protocol to answer every
 * statement with nothing, and that can fail at one of them: for what happens
 * to a connection, which a real database cannot be made to do on cue.
 */
import net from "node:net";
import { VALUE_FORMATS_STATEMENT } from "../../src/connection";

/** How a connection fails: its socket reset, its session ended by the server, or no answer, the socket left open. */
export type Failure = "reset" | "ended" | "silent";
/**
 * Where: before the login is answered, at what a new connection is told before
 * it is used, or at a statement of its user's that starts with this.
 */
export type FailurePoint = "connecting" | "settings" | "begin" | "select" | "commit" | "rollback";

const message = (type: string, body: Buffer = Buffer.alloc(0)) => {
    const head = Buffer.alloc(5);
    head.write(type, 0, "latin1");
    head.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([head, body]);
};
const text = (value: string) => Buffer.from(`${value}\0`);
const LOGIN = Buffer.concat([message("R", Buffer.alloc(4)), message("Z", Buffer.from("I"))]);
const SHUTDOWN = message("E", Buffer.concat(["SFATAL", "VFATAL", "C57P01", "Mterminating connection due to administrator command", ""].map(text)));

export interface FakePostgres {
    url: string;
    /** Every statement it was sent, on whichever connection. */
    received: string[];
    /** Fail every connection that gets to `at`, until told otherwise. */
    fail(at: FailurePoint, how: Failure): void;
    heal(): void;
    /** Read what is sent from here on only after `ms`. */
    slow(ms: number): void;
    close(): Promise<void>;
}

export async function fakePostgres(): Promise<FakePostgres> {
    let fault: { at: FailurePoint; how: Failure } | undefined;
    let delay = 0;
    const received: string[] = [];
    const sockets = new Set<net.Socket>();

    const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket)).on("error", () => undefined);
        let held = Buffer.alloc(0);
        let loggedIn = false;
        let silent = false;
        let transaction = "I";

        /** Whether the connection fails here. */
        const fails = (point: string): boolean => {
            if (point !== "connecting") received.push(point);
            const settings = point === VALUE_FORMATS_STATEMENT;
            if (!fault || (settings ? fault.at !== "settings" : !point.toLowerCase().startsWith(fault.at))) return false;
            if (fault.how === "reset") socket.resetAndDestroy();
            else if (fault.how === "ended") socket.end(SHUTDOWN);
            silent = true;
            return true;
        };
        const run = (statement: string) => {
            const word = statement.trim().split(/\s+/)[0].toUpperCase();
            if (word === "BEGIN") transaction = "T";
            if (word === "COMMIT" || word === "ROLLBACK") transaction = "I";
            socket.write(message("C", text(word === "SELECT" ? "SELECT 0" : word)));
        };

        const read = (chunk: Buffer) => {
            held = Buffer.concat([held, chunk]);
            while (!silent) {
                if (!loggedIn) {
                    if (held.length < 4 || held.length < held.readInt32BE(0)) return;
                    held = held.subarray(held.readInt32BE(0));
                    if (fails("connecting")) return;
                    loggedIn = true;
                    socket.write(LOGIN);
                    continue;
                }
                if (held.length < 5 || held.length < 1 + held.readInt32BE(1)) return;
                const size = 1 + held.readInt32BE(1);
                const type = String.fromCharCode(held[0]);
                const body = held.subarray(5, size);
                held = held.subarray(size);
                if (type === "X") {
                    socket.end();
                } else if (type === "Q") {
                    const statement = body.toString("utf8", 0, body.length - 1);
                    if (fails(statement)) return;
                    run(statement);
                    socket.write(message("Z", Buffer.from(transaction)));
                } else if (type === "P") {
                    // The unnamed statement: its name is an empty string.
                    const statement = body.toString("utf8", 1, body.indexOf(0, 1));
                    if (fails(statement)) return;
                    socket.write(message("1"));
                    statements.push(statement);
                } else if (type === "B") {
                    socket.write(message("2"));
                } else if (type === "D") {
                    socket.write(message("n"));
                } else if (type === "E") {
                    run(statements.shift() ?? "");
                } else if (type === "S") {
                    socket.write(message("Z", Buffer.from(transaction)));
                }
            }
        };
        const statements: string[] = [];
        socket.on("data", (data) => {
            const chunk = typeof data === "string" ? Buffer.from(data) : data;
            if (delay > 0) setTimeout(read, delay, chunk); else read(chunk);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");

    return {
        url: `postgresql://u:p@127.0.0.1:${address.port}/db`,
        received,
        fail: (at, how) => { fault = { at, how }; },
        heal: () => { fault = undefined; },
        slow: (ms) => { delay = ms; },
        close: () => new Promise((resolve) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => resolve());
        })
    };
}
