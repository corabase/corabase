/**
 * A pooler in transaction mode with a set number of server connections, in
 * front of a real Postgres: a client gets one for as long as its transaction
 * is open, and waits when all are taken.
 *
 * It knows no password. The first clients log in through it, and their server
 * connections are the pool; later ones are let in with what those were told.
 */
import net from "node:net";

export interface SmallPooler {
    url: string;
    close(): Promise<void>;
}

const READY = "Z".charCodeAt(0);
const TERMINATE = "X".charCodeAt(0);
const SYNC = "S".charCodeAt(0);
const QUERY = "Q".charCodeAt(0);
const AUTHENTICATION = "R".charCodeAt(0);

/** Calls `each` with every whole message of a stream, `header` bytes of type before its length. */
function messages(each: (message: Buffer) => void): (chunk: Buffer) => void {
    let held = Buffer.alloc(0);
    return chunk => {
        held = Buffer.concat([held, chunk]);
        while (held.length >= 5 && held.length >= 1 + held.readInt32BE(1)) {
            const size = 1 + held.readInt32BE(1);
            each(held.subarray(0, size));
            held = held.subarray(size);
        }
    };
}

class ServerConnection {
    client: net.Socket | undefined;
    /** Requests sent whose `ReadyForQuery` has not come back. */
    pending = 0;
    constructor(readonly socket: net.Socket) {}
}

export async function smallPooler(databaseUrl: string, size: number): Promise<SmallPooler> {
    const target = new URL(databaseUrl);
    const idle: ServerConnection[] = [];
    const waiting: ((server: ServerConnection) => void)[] = [];
    const greeting: Buffer[] = [];
    let greeted = false;
    const sockets = new Set<net.Socket>();
    let opened = 0;

    const free = (server: ServerConnection) => {
        server.client = undefined;
        server.pending = 0;
        const next = waiting.shift();
        if (next) next(server);
        else idle.push(server);
    };
    const take = () => new Promise<ServerConnection>(resolve => {
        const server = idle.pop();
        if (server) resolve(server);
        else waiting.push(resolve);
    });

    /** Relays one login, and keeps the connection it made. */
    const open = (client: net.Socket, startup: Buffer) => {
        const socket = net.connect(Number(target.port), target.hostname, () => socket.write(startup));
        sockets.add(socket);
        socket.on("error", () => undefined);
        const server = new ServerConnection(socket);
        server.client = client;
        server.pending = 1;
        const first = greeting.length === 0;
        socket.on("data", messages(message => {
            const authenticating = message[0] === AUTHENTICATION && message.readInt32BE(5) !== 0;
            if (first && !greeted && !authenticating) greeting.push(message);
            server.client?.write(message);
            if (message[0] !== READY) return;
            greeted = true;
            server.pending--;
            if (server.pending <= 0 && message[5] === "I".charCodeAt(0)) free(server);
        }));
        return server;
    };

    const proxy = net.createServer(client => {
        sockets.add(client);
        client.on("error", () => undefined);
        let mine: ServerConnection | undefined;
        let queue = Promise.resolve();
        client.once("data", startup => {
            if (opened < size) {
                opened++;
                mine = open(client, typeof startup === "string" ? Buffer.from(startup) : startup);
            } else if (greeted) client.write(Buffer.concat(greeting));
            else {
                queue = take().then(server => {
                    client.write(Buffer.concat(greeting));
                    free(server);
                });
            }
            client.on("data", messages(message => {
                queue = queue.then(async () => {
                    if (message[0] === TERMINATE) {
                        client.end();
                        return;
                    }
                    if (!mine || mine.client !== client) {
                        mine = await take();
                        mine.client = client;
                    }
                    if (message[0] === SYNC || message[0] === QUERY) mine.pending++;
                    mine.socket.write(message);
                });
            }));
        });
        client.on("close", () => {
            void queue.then(() => {
                if (mine?.client !== client) return;
                // As PgBouncer does with a client gone in mid-transaction.
                mine.client = undefined;
                mine.pending++;
                mine.socket.write(Buffer.from([QUERY, 0, 0, 0, 13, ...Buffer.from("ROLLBACK"), 0]));
            });
        });
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    const address = proxy.address();
    const url = new URL(databaseUrl);
    url.hostname = "127.0.0.1";
    url.port = String(typeof address === "object" && address ? address.port : 0);
    return {
        url: url.href,
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise(resolve => proxy.close(resolve));
        }
    };
}
