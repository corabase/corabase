import { afterEach, describe, expect, it } from "@jest/globals";
import { createServer, type Server, type Socket } from "node:net";
import {
    databaseWaitSecondsFrom,
    pingDatabase,
    pingTargetOf,
    readFirstAnswer,
    startupMessage,
    waitForDatabase,
    waitForPostgresSources,
    type DatabasePing,
    type PingTarget
} from "./database-wait";
import { RUNTIME_DATABASE_WAIT_ENV, RUNTIME_STARTUP_BUDGET_SECONDS } from "../deploy/pod-contract";

/**
 * `CORABASE_DATABASE_WAIT_SECONDS`: boot waits for a database that is still
 * starting instead of ending on its first query. What matters is that it waits
 * for the right answers, stops at the right answers, and never waits at all
 * when it was not asked to.
 */

/** An ErrorResponse carrying one SQLSTATE, the way Postgres sends it. */
function errorResponse(code: string): Buffer {
    const fields = Buffer.from(`SFATAL\0C${code}\0Mthe database system is starting up\0\0`, "utf8");
    const head = Buffer.alloc(5);
    head.write("E", 0);
    head.writeInt32BE(4 + fields.length, 1);
    return Buffer.concat([head, fields]);
}

/** AuthenticationSASL, which a CloudNativePG database sends first. */
const AUTH_REQUEST = (() => {
    const body = Buffer.from("SCRAM-SHA-256\0\0", "utf8");
    const head = Buffer.alloc(9);
    head.write("R", 0);
    head.writeInt32BE(8 + body.length, 1);
    head.writeInt32BE(10, 5);
    return Buffer.concat([head, body]);
})();

describe("the setting", () => {
    it("is no wait when unset or empty", () => {
        expect(databaseWaitSecondsFrom({})).toBe(0);
        expect(databaseWaitSecondsFrom({ [RUNTIME_DATABASE_WAIT_ENV]: " " })).toBe(0);
        expect(databaseWaitSecondsFrom({ [RUNTIME_DATABASE_WAIT_ENV]: "0" })).toBe(0);
    });

    it("reads whole seconds", () => {
        expect(databaseWaitSecondsFrom({ [RUNTIME_DATABASE_WAIT_ENV]: "240" })).toBe(240);
    });

    it.each(["abc", "-1", "1.5", "1e3", "3601"])("refuses %p by name", (raw) => {
        expect(() => databaseWaitSecondsFrom({ [RUNTIME_DATABASE_WAIT_ENV]: raw })).toThrow(RUNTIME_DATABASE_WAIT_ENV);
    });

    it("leaves the startup probe room above what the platform asks for", () => {
        // saas writes 240 (WAKE_DATABASE_WAIT_SECONDS); a wait at or past the
        // startup budget would be killed by the probe while it is only waiting.
        expect(240).toBeLessThan(RUNTIME_STARTUP_BUDGET_SECONDS);
    });
});

describe("the connection string", () => {
    it("reads CloudNativePG's app URI", () => {
        expect(pingTargetOf("postgresql://app:s3cr%3Ft@postgres-rw.corabase-tenant-x:5432/app"))
            .toEqual({ host: "postgres-rw.corabase-tenant-x", port: 5432, user: "app", database: "app" });
    });

    it("defaults the port and the database the way libpq does", () => {
        expect(pingTargetOf("postgres://u@db.local")).toEqual({ host: "db.local", port: 5432, user: "u", database: "u" });
    });

    it("reads a bracketed IPv6 host", () => {
        expect(pingTargetOf("postgres://u@[::1]:6543/d")?.host).toBe("::1");
    });

    it.each([
        "postgres://u@h1,h2/d",
        "postgres://u@/d?host=/var/run/postgresql",
        "mysql://u@h/d",
        "not a url"
    ])("does not wait for %p", (cs) => {
        expect(pingTargetOf(cs)).toBeNull();
    });
});

describe("the protocol", () => {
    it("writes a protocol 3.0 startup message with its own length", () => {
        const m = startupMessage({ user: "app", database: "app" });
        expect(m.readInt32BE(0)).toBe(m.length);
        expect(m.readInt32BE(4)).toBe(196608);
        expect(m.subarray(8).toString("utf8")).toBe("user\0app\0database\0app\0\0");
    });

    it("reads an authentication request as taking connections", () => {
        expect(readFirstAnswer(AUTH_REQUEST)).toEqual({ state: "accepting" });
    });

    it("reads 57P03 as starting", () => {
        expect(readFirstAnswer(errorResponse("57P03"))).toEqual({ state: "starting" });
    });

    it.each(["28P01", "28000", "3D000", "53300"])("reads %s as a server that is there", (code) => {
        // The driver reports these, at once, in its own words; waiting would only delay that.
        expect(readFirstAnswer(errorResponse(code))).toEqual({ state: "accepting" });
    });

    it("waits for the rest of a message that arrived in pieces", () => {
        const whole = errorResponse("57P03");
        expect(readFirstAnswer(whole.subarray(0, 3))).toBeNull();
        expect(readFirstAnswer(whole.subarray(0, whole.length - 4))).toBeNull();
        expect(readFirstAnswer(whole)).toEqual({ state: "starting" });
    });
});

describe("one look over a real socket", () => {
    let server: Server | undefined;
    afterEach(async () => {
        await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
        server = undefined;
    });

    /** A server that answers every startup message with `answer`, after checking what it was sent. */
    async function listen(answer: Buffer, seen: Buffer[] = []): Promise<PingTarget> {
        server = createServer((socket: Socket) => {
            socket.once("data", (d: Buffer) => {
                seen.push(d);
                socket.write(answer);
            });
            socket.on("error", () => undefined);
        });
        await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("no port");
        return { host: "127.0.0.1", port: address.port, user: "app", database: "app" };
    }

    it("sends the startup message and reads a starting database", async () => {
        const seen: Buffer[] = [];
        const target = await listen(errorResponse("57P03"), seen);
        expect(await pingDatabase(target)).toEqual({ state: "starting" });
        expect(seen[0]).toEqual(startupMessage(target));
    });

    it("reads a database that asks for a password as taking connections", async () => {
        const target = await listen(AUTH_REQUEST);
        expect(await pingDatabase(target)).toEqual({ state: "accepting" });
    });

    it("reads a closed port as unreachable", async () => {
        const target = await listen(AUTH_REQUEST);
        await new Promise<void>((r) => server!.close(() => r()));
        server = undefined;
        const outcome = await pingDatabase(target);
        expect(outcome).toEqual({ state: "unreachable", reason: "ECONNREFUSED" });
    });
});

describe("the wait", () => {
    /** A clock that only moves when the wait sleeps, and a script of answers. */
    function scripted(answers: DatabasePing["state"][]) {
        let t = 0;
        const calls: PingTarget[] = [];
        return {
            calls,
            options: {
                now: () => t,
                sleep: async (ms: number) => { t += ms; },
                ping: async (target: PingTarget): Promise<DatabasePing> => {
                    calls.push(target);
                    const s = answers[Math.min(calls.length - 1, answers.length - 1)];
                    return s === "unreachable" ? { state: s, reason: "ECONNREFUSED" } : { state: s };
                }
            }
        };
    }
    const URL = "postgresql://app:pw@postgres-rw:5432/app";

    it("returns at the first answer that takes connections", async () => {
        const s = scripted(["unreachable", "unreachable", "starting", "accepting", "accepting"]);
        expect(await waitForDatabase(URL, 60_000, s.options)).toBe(true);
        expect(s.calls).toHaveLength(4);
    });

    it("gives up at the budget, and says so by returning false", async () => {
        const s = scripted(["starting"]);
        expect(await waitForDatabase(URL, 2_000, s.options)).toBe(false);
        // 250 ms apart over 2 s: never past it.
        expect(s.calls.length).toBeLessThanOrEqual(8);
        expect(s.calls.length).toBeGreaterThanOrEqual(7);
    });

    it("does not look at all for a string it cannot knock on", async () => {
        const s = scripted(["starting"]);
        expect(await waitForDatabase("postgres://u@h1,h2/d", 60_000, s.options)).toBe(true);
        expect(s.calls).toHaveLength(0);
    });
});

describe("the boot step", () => {
    const sources = [
        { engine: "postgres", connectionString: "postgresql://app:pw@postgres-rw:5432/app" },
        { engine: "postgres", connectionString: "postgresql://app:pw@postgres-rw:5432/app" },
        { engine: "mongodb", connectionString: "mongodb://m:27017/x" },
        { engine: "postgres", connectionString: "postgresql://app:pw@analytics-rw:5432/a" }
    ];

    it("waits for nothing when it was not asked to", async () => {
        let looked = 0;
        await waitForPostgresSources(sources, {}, { ping: async () => { looked++; return { state: "starting" }; } });
        expect(looked).toBe(0);
    });

    it("waits once per Postgres database, and for nothing else", async () => {
        const hosts: string[] = [];
        await waitForPostgresSources(sources, { [RUNTIME_DATABASE_WAIT_ENV]: "30" }, {
            ping: async (t) => { hosts.push(t.host); return { state: "accepting" }; }
        });
        expect(hosts).toEqual(["postgres-rw", "analytics-rw"]);
    });

    it("shares one budget across the databases", async () => {
        let t = 0;
        const hosts: string[] = [];
        await waitForPostgresSources(sources, { [RUNTIME_DATABASE_WAIT_ENV]: "1" }, {
            now: () => t,
            sleep: async (ms) => { t += ms; },
            ping: async (target) => { hosts.push(target.host); return { state: "starting" }; }
        });
        // The first database used the second up; the second gets at most the
        // one look the last sliver allows, and no waiting.
        expect(hosts.filter((h) => h === "postgres-rw").length).toBeGreaterThanOrEqual(3);
        expect(hosts.filter((h) => h === "analytics-rw").length).toBeLessThanOrEqual(1);
        expect(t).toBeLessThanOrEqual(1_000);
    });
});
