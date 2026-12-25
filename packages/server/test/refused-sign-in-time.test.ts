/**
 * A refused password says nothing by the time it takes, imported hash or not,
 * and refusing many of them does not hold the server up.
 *
 * An account imported with a bcrypt hash (`POST /admin/users/import`) has it
 * until its first sign-in. Checking one is several times the work of a scrypt
 * derivation, in JavaScript, so a wrong password was refused later for such an
 * address than for one nobody has, and nothing else was served meanwhile.
 *
 * With the real password hooks, and one hash at cost 12, which Laravel and
 * Django write.
 */
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { hashSync } from "bcryptjs";
import { Hono } from "hono";
import { errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { lastChance, REFUSED_SIGN_IN_MS } from "../src/auth/imported-hash-check";
import { configureJwt } from "../src/auth/jwt";
import { hashPassword, verifyPassword } from "../src/auth/password";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { createAccountProof } from "../src/auth/reauthentication";
import { identityWorld } from "./helpers/identity-world";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const PASSWORD = "Right-Passw0rd";
const COST_12 = hashSync(PASSWORD, 12);
const COST_10 = hashSync(PASSWORD, 10);
const COST_4 = hashSync(PASSWORD, 4);
/** How far apart two answers held to the same moment may land on a loaded machine. */
const JITTER_MS = 400;

beforeAll(() => configureJwt({ secret: "refused-sign-in-time-secret-0123456789abcdef", accessExpiresIn: "1h" }));

const savedHops = process.env.TRUSTED_PROXY_HOPS;
beforeEach(() => { process.env.TRUSTED_PROXY_HOPS = "1"; });
afterAll(() => {
    if (savedHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
    else process.env.TRUSTED_PROXY_HOPS = savedHops;
});

/** A sender nobody else in a test is: one sender's refusals wait for each other. */
let senders = 0;
const someone = () => `198.51.100.${++senders % 250 + 1}`;
const spread = (times: number[]) => Math.max(...times) - Math.min(...times);

async function world() {
    const w = await identityWorld({ limiters: createAuthLimiters(), authHooks: undefined });
    const account = (email: string, passwordHash: string | null) => {
        w.store.seedUser(email, []);
        const user = [...w.store.users.values()].find(one => one.email === email);
        if (!user) throw new Error("not seeded");
        user.passwordHash = passwordHash;
    };
    account("imported@corp.com", COST_12);
    account("imported-10@corp.com", COST_10);
    account("imported-4@corp.com", COST_4);
    account("scrypt@corp.com", await hashPassword(PASSWORD));
    account("passwordless@corp.com", null);
    account("unreadable@corp.com", "not a hash");
    /** Sign in, and when it was answered. */
    const login = async (email: string, password = "Wrong-Passw0rd", sender = someone()) => {
        const started = performance.now();
        const res = await w.app.request("/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Forwarded-For": sender },
            body: JSON.stringify({ email, password })
        });
        const json = await res.json();
        const at = performance.now();
        return { status: res.status, json, at, ms: at - started, retryAfter: res.headers.get("Retry-After") };
    };
    return { ...w, login };
}

/**
 * Runs `during` while 50 wrong passwords wait to be checked, as many as may.
 * The thread gets no check until it is over: a check at cost 4 takes a
 * millisecond, and on a busy machine the first was done, and there was room
 * again, before the request that is to be turned away had come that far. The
 * 50 are over when this is, whatever `during` does: they would wait in the next
 * test too.
 */
async function whileFiftyWait(storedHash: string, during: () => Promise<void>): Promise<boolean[]> {
    // The sample a first refusal takes would be behind the 50, and is waited for.
    await lastChance(someone(), undefined);
    const held: Array<() => void> = [];
    const send = Worker.prototype.postMessage;
    const thread = jest.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, asked: unknown) {
        held.push(() => send.call(this, asked));
    });
    const waiting = Array.from({ length: 50 }, () => verifyPassword("Wrong-Passw0rd", storedHash));
    try {
        await during();
    } finally {
        thread.mockRestore();
        held.forEach(check => check());
        await Promise.allSettled(waiting);
    }
    return Promise.all(waiting);
}

describe("how long a refused password takes", () => {
    it("is the same for an imported account as for every other address, from the first one on", async () => {
        const { login } = await world();
        const emails = ["imported", "scrypt", "passwordless", "unreadable", "nobody"].map(name => `${name}@corp.com`);
        const answers = await Promise.all(emails.map(email => login(email)));

        for (const { status, json, ms } of answers) {
            expect({ status, code: json.error.code }).toEqual({ status: 401, code: "INVALID_CREDENTIALS" });
            expect(ms).toBeGreaterThanOrEqual(REFUSED_SIGN_IN_MS - 25);
        }
        expect(spread(answers.map(({ at }) => at))).toBeLessThan(JITTER_MS);
    });

    it("is the same when one sender asks many times at once", async () => {
        const { login } = await world();
        const burst = async (email: string) => {
            const sender = someone();
            return (await Promise.all(Array.from({ length: 6 }, () => login(email, undefined, sender)))).map(({ ms }) => ms).sort((a, b) => a - b);
        };
        const [imported, nobody] = await Promise.all([burst("imported-10@corp.com"), burst("nobody@corp.com")]);
        imported.forEach((ms, i) => expect(Math.abs(ms - nobody[i])).toBeLessThan(JITTER_MS));
    });

    it("is not waited for by a right password, whoever else is refused at the same address", async () => {
        const { login } = await world();
        const sender = someone();
        const wrong = Array.from({ length: 4 }, () => login("imported-10@corp.com", undefined, sender));
        const right = await login("scrypt@corp.com", PASSWORD, sender);
        expect(right.status).toBe(200);
        expect((await Promise.all(wrong)).every(({ at }) => at > right.at)).toBe(true);
        expect((await login("imported@corp.com", PASSWORD)).status).toBe(200);
    });

    it("is not waited for by the right password of an imported account either", async () => {
        const { login } = await world();
        const sender = someone();
        const wrong = Array.from({ length: 6 }, () => login("nobody@corp.com", undefined, sender));
        const right = await login("imported-10@corp.com", PASSWORD, sender);
        expect(right.status).toBe(200);
        expect((await Promise.all(wrong)).every(({ at }) => at > right.at)).toBe(true);
    });
});

describe("many refused passwords at once", () => {
    it("leave the server free while an imported one is checked", async () => {
        await verifyPassword("warm-up", COST_4);
        const before = performance.eventLoopUtilization();
        for (let i = 0; i < 4; i++) expect(await verifyPassword("Wrong-Passw0rd", COST_12)).toBe(false);
        expect(performance.eventLoopUtilization(before).utilization).toBeLessThan(0.5);
        expect(await verifyPassword(PASSWORD, COST_12)).toBe(true);
    });

    it("are refused alike while too many imported ones wait, and a right password is not", async () => {
        const { login } = await world();
        let comeBack = { at: 0, seconds: 0 };
        // From as many places: 50 wait, and the rest are turned away.
        const checked = await whileFiftyWait(COST_10, async () => {
            await expect(verifyPassword(PASSWORD, COST_4)).rejects.toMatchObject({ statusCode: 429, code: "RATE_LIMITED" });
            const [imported, nobody, scrypt, right] = await Promise.all([
                login("imported@corp.com"), login("nobody@corp.com"), login("scrypt@corp.com"), login("scrypt@corp.com", PASSWORD)
            ]);

            expect([imported.status, imported.json.error.code]).toEqual([429, "RATE_LIMITED"]);
            // The answer says when, and it is when these 50 are done, here too.
            expect(Number(imported.retryAfter)).toBeGreaterThan(0);
            expect(imported.json.error.message).toBe(`Too many authentication attempts, please try again in ${imported.retryAfter} seconds.`);
            for (const other of [nobody, scrypt]) {
                expect([other.status, other.json, other.retryAfter]).toEqual([imported.status, imported.json, imported.retryAfter]);
            }
            expect(spread([imported.at, nobody.at, scrypt.at])).toBeLessThan(JITTER_MS);
            expect(right.status).toBe(200);
            comeBack = { at: imported.at, seconds: Number(imported.retryAfter) };
        });

        expect(checked).toEqual(Array<boolean>(50).fill(false));
        // And it is over with them, before the time that was named.
        expect(performance.now() - comeBack.at).toBeLessThan(comeBack.seconds * 1000);
        expect((await login("imported@corp.com")).status).toBe(401);
    });

    it("are told when to come back where an account is asked for its password again, too", async () => {
        const { app, store, login } = await world();
        const { json } = await login("scrypt@corp.com", PASSWORD);
        for (const user of store.users.values()) if (user.email === "scrypt@corp.com") user.passwordHash = COST_4;
        await whileFiftyWait(COST_4, async () => {
            const res = await app.request("/auth/change-password", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Forwarded-For": someone(), Authorization: `Bearer ${json.tokens.accessToken}` },
                body: JSON.stringify({ oldPassword: PASSWORD, newPassword: "Another-Passw0rd" })
            });
            expect(res.status).toBe(429);
            expect((await res.json()).error.message).toContain(` in ${res.headers.get("Retry-After")} seconds.`);
        });
    });

    it("are told so by a route outside sign-in that asks for the password, such as the one that makes an API key", async () => {
        const { repository, store } = await world();
        const user = [...store.users.values()].find(({ email }) => email === "imported-4@corp.com");
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.use("*", async (c, next) => { c.set("user", { uid: user?.id ?? "", roles: [] }); await next(); });
        app.post("/", createAccountProof({ authRepo: repository }).require({ action: "make a key" }), c => c.text("made"));
        await whileFiftyWait(COST_4, async () => {
            const res = await app.request("/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
            expect(res.status).toBe(429);
            expect((await res.json()).error.message).toContain(` in ${res.headers.get("Retry-After")} seconds.`);
        });
    });
});

describe("what checks a bcrypt hash", () => {
    it("is the request thread where no other can be started", async () => {
        jest.resetModules();
        jest.doMock("node:worker_threads", () => { throw new Error("no threads here"); });
        const alone = await import("../src/auth/password");
        expect(await alone.verifyPassword(PASSWORD, COST_4)).toBe(true);
        expect(await alone.verifyPassword("Wrong-Passw0rd", COST_4)).toBe(false);
        jest.dontMock("node:worker_threads");
    });

    it("is the request thread for a check another one died in, and the next one starts afresh", async () => {
        jest.resetModules();
        const real = jest.requireActual<typeof import("node:worker_threads")>("node:worker_threads");
        let started = 0;
        class Dying extends real.Worker {
            constructor(code: string, options: import("node:worker_threads").WorkerOptions) {
                super(++started === 1 ? 'require("node:worker_threads").parentPort.once("message", () => { throw new Error("out of memory"); })' : code, options);
            }
        }
        jest.doMock("node:worker_threads", () => ({ ...real, Worker: Dying }));
        const mortal = await import("../src/auth/password");
        expect(await mortal.verifyPassword(PASSWORD, COST_4)).toBe(true);
        expect(await mortal.verifyPassword("Wrong-Passw0rd", COST_4)).toBe(false);
        expect(started).toBe(2);
        jest.dontMock("node:worker_threads");
    });

    it("is a project's own `verifyPassword`, once, where it has one", async () => {
        const asked: string[] = [];
        const w = await identityWorld({
            limiters: createAuthLimiters(),
            authHooks: { hashPassword: async () => COST_4, verifyPassword: async (password, stored) => { asked.push(stored); return password === PASSWORD; } }
        });
        const { id } = w.store.seedUser("own@corp.com", []);
        await w.repository.updatePassword(id, COST_4);
        expect((await w.call("POST", "/auth/login", { email: "own@corp.com", password: PASSWORD })).status).toBe(200);
        expect(asked).toEqual([COST_4]);
    });
});
