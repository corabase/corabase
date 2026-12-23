/**
 * Checking a password against an imported bcrypt hash, and answering a refused
 * one so that nobody can tell it was checked that way.
 *
 * bcryptjs is plain JavaScript: a check at the cost other systems store (10 to
 * 12) is a tenth of a second or more of it, several times a scrypt derivation.
 * On the request thread that was the server standing still for as long, once
 * per wrong password. It was also the answer to a question nobody may ask: the
 * refusal that took longer named an address with an imported account.
 *
 * So the checks run one after another on a thread of their own, and a refused
 * sign-in, whatever the account, is answered a set time after it began
 * ({@link lastChance}). Waiting costs a timer, so a flood of refusals is no
 * more work than it was. A right password waits for nothing but its own check.
 *
 * @module
 */
import type { Worker } from "node:worker_threads";
import type { Context } from "hono";
import { ApiError } from "../api/errors";
import { logger } from "../utils/logger";

/** A refused sign-in is answered this long after it began, or later where this server is slow: see {@link holdMs}. */
export const REFUSED_SIGN_IN_MS = 1000;

/**
 * Refusals one sender may have under way; the next waits for one to be
 * answered. Sent all at once, the checks of one imported account wait for each
 * other, and its refusals would come later than another's after all.
 */
const REFUSALS_AT_ONCE = 2;

/** A refusal is held for this many times what the checks under way took so far. */
const HOLD_MARGIN = 1.25;

/** No refusal is held longer, however slow a hash this server has met. */
const LONGEST_HOLD_MS = 10_000;

/** Checks waiting at once. One more is refused, and so is every other sign-in that would be. */
const MOST_WAITING = 50;

/** A check is given up after this: cost 31, which an import may carry, would hold everybody else's for days. */
const GIVE_UP_MS = 30_000;

/** The thread is ended after this long without a check. An account takes one: its first sign-in replaces the hash. */
const IDLE_MS = 30_000;

/** How long a check counts towards {@link holdMs}, and how often a sample is taken. */
const REMEMBERED_MS = 10 * 60 * 1000;

/** A hash at cost 10, of nobody's password. */
const SAMPLE_HASH = "$2b$10$" + ".".repeat(53);

interface Checked {
    matches: boolean;
    tookMs: number;
}

let last: Promise<unknown> = Promise.resolve();
let waiting = 0;
/** The remembered checks that took longer than every one since. */
let slowest: Array<{ ms: number; at: number }> = [];
let sampledAt = -Infinity;
let sample: Promise<unknown> = last;

/** Whether `password` is the one behind the bcrypt hash `storedHash`. */
export async function checkImportedHash(password: string, storedHash: string): Promise<boolean> {
    if (waiting >= MOST_WAITING) throw tooMany();
    waiting++;
    const check = last.then(() => bcryptCheck(password, storedHash));
    last = check.catch(() => undefined);
    try {
        const { matches, tookMs } = await check;
        remember(tookMs);
        return matches;
    } finally {
        waiting--;
    }
}

/**
 * The rest of a sign-in whose password is not the account's own scrypt hash's:
 * `check` for an account with an imported hash, nothing for any other. True
 * for a right password, at once. Otherwise false, a set time after it began,
 * so that the two cannot be told apart. With too many checks waiting both are
 * a 429, since an imported password could not have been checked.
 */
export async function lastChance(sender: string, check: (() => Promise<boolean>) | undefined): Promise<boolean> {
    // Before a check of ours, so that a sample is not late for it.
    void takeSample();
    if (!check || waiting > 0) return refuseInTurn(sender, check);
    // The thread is free: an imported password does not wait for the refusals
    // of others at its address, an office's or a whole site's behind a proxy
    // nobody declared, to find out that it is right.
    const early = check();
    const refused = refuseInTurn(sender, () => early);
    return Promise.race([refused, early.then(matches => matches || refused, () => refused)]);
}

/** {@link lastChance}, once the sender's earlier refusals leave room. */
async function refuseInTurn(sender: string, check: (() => Promise<boolean>) | undefined): Promise<boolean> {
    const done = await turnOf(sender);
    try {
        await takeSample();
        const full = waiting >= MOST_WAITING;
        // Settled before the check, whose own time is not to show in it.
        const until = Date.now() + holdMs();
        if (check && !full && await check()) return true;
        const remaining = until - Date.now();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
        if (full) throw tooMany();
        return false;
    } finally {
        done();
    }
}

/** Who is being refused right now, and who of the same sender waits for that. */
const refusing = new Map<string, { underWay: number; next: Array<() => void> }>();

/** Resolves when `sender` has room for one more refusal, to what gives it up again. */
async function turnOf(sender: string): Promise<() => void> {
    const mine = refusing.get(sender) ?? { underWay: 0, next: [] };
    refusing.set(sender, mine);
    if (mine.underWay < REFUSALS_AT_ONCE) mine.underWay++;
    else await new Promise<void>(resolve => mine.next.push(resolve));
    return () => {
        const next = mine.next.shift();
        if (next) next();
        else if (--mine.underWay === 0) refusing.delete(sender);
    };
}

/**
 * How long a refusal takes: longer than as many checks as one sender can have
 * under way take here, in whole seconds, so that it does not move with each
 * check and tell of the last one. A hash at a higher cost than 12 is hidden
 * from its second check on.
 */
function holdMs(): number {
    const checks = REFUSALS_AT_ONCE * HOLD_MARGIN * Math.max(0, ...slowest.map(({ ms }) => ms));
    return Math.min(LONGEST_HOLD_MS, Math.max(1, Math.ceil(checks / REFUSED_SIGN_IN_MS)) * REFUSED_SIGN_IN_MS);
}

function remember(ms: number): void {
    const at = Date.now();
    slowest = [...slowest.filter(check => check.ms > ms && at - check.at < REMEMBERED_MS), { ms, at }];
}

/**
 * Time a check, every ten minutes while sign-ins are refused, so that the first
 * imported password refused is held for long enough already. It counts as one
 * at cost 12, the highest the common systems default to, which is four times
 * the work.
 */
function takeSample(): Promise<unknown> {
    if (Date.now() - sampledAt >= REMEMBERED_MS) {
        sampledAt = Date.now();
        last = sample = last.then(() => bcryptCheck("", SAMPLE_HASH)).then(({ tookMs }) => remember(4 * tookMs)).catch(() => undefined);
    }
    return sample;
}

/** The seconds each refusal of {@link tooMany} names, for its `Retry-After`. */
const comeBackIn = new WeakMap<Error, number>();

/**
 * The refusal of a password that could not be checked. It names the time in
 * which all that wait are, reckoned from {@link holdMs} and not from the
 * checks themselves: that moves in whole seconds, so it is the same for every
 * address and does not tell of the last check.
 */
function tooMany(): ApiError {
    const seconds = Math.ceil(MOST_WAITING * holdMs() / (REFUSALS_AT_ONCE * HOLD_MARGIN) / 1000);
    const refusal = new ApiError(429, "RATE_LIMITED", `Too many authentication attempts, please try again in ${seconds} seconds.`);
    comeBackIn.set(refusal, seconds);
    return refusal;
}

/** Sets `Retry-After` on the answer to `error` where it is a password that could not be checked. */
export function sayWhenToComeBack(error: unknown, c: Context): void {
    const seconds = error instanceof Error ? comeBackIn.get(error) : undefined;
    if (seconds !== undefined) c.header("Retry-After", String(seconds));
}

/** What the thread runs. It is handed bcryptjs's path, since its own code is a string and has none to resolve from. */
const THREAD = `
const { parentPort, workerData } = require("node:worker_threads");
const { compareSync } = require(workerData);
parentPort.on("message", ({ password, storedHash }) => {
    const started = performance.now();
    const matches = compareSync(password, storedHash);
    parentPort.postMessage({ matches, tookMs: performance.now() - started });
});
`;

let thread: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
/** Set once a thread could not be used here: the checks are made on this one from then on. */
let threadless = false;

function bcryptCheck(password: string, storedHash: string): Promise<Checked> {
    return threadless ? checkHere(password, storedHash) : checkOnThread(password, storedHash);
}

async function checkHere(password: string, storedHash: string): Promise<Checked> {
    const { compare } = await import("bcryptjs");
    const started = performance.now();
    return { matches: await compare(password, storedHash), tookMs: performance.now() - started };
}

async function checkOnThread(password: string, storedHash: string): Promise<Checked> {
    clearTimeout(idle);
    try {
        thread ??= await startThread();
    } catch (error) {
        threadless = true;
        logger.warn("Imported password hashes are checked on the request thread: no thread could be started for them", {
            error: error instanceof Error ? error.message : error
        });
        return checkHere(password, storedHash);
    }
    let checked: Checked | undefined;
    try {
        checked = await answerFrom(thread, { password, storedHash });
    } catch (error) {
        // Out of memory, or killed: the next check starts another. This one is
        // made here, or a right password would be a 500 for as long as threads die.
        thread = undefined;
        logger.warn("The thread that checks imported password hashes ended during a check, which is made on the request thread instead", {
            error: error instanceof Error ? error.message : error
        });
        return checkHere(password, storedHash);
    }
    if (!checked) {
        endThread();
        logger.error(`An imported password hash took longer than ${GIVE_UP_MS / 1000} s to check and was refused; its account has to reset the password`, {
            cost: storedHash.slice(4, 6)
        });
        return { matches: false, tookMs: GIVE_UP_MS };
    }
    idle = setTimeout(endThread, IDLE_MS);
    idle.unref?.();
    return checked;
}

/** One check on `on`, or `undefined` once it took too long. The process stays up for it, and not for an idle thread. */
function answerFrom(on: Worker, asked: { password: string; storedHash: string }): Promise<Checked | undefined> {
    return new Promise((resolve, reject) => {
        const settle = () => {
            clearTimeout(giveUp);
            on.off("message", answered);
            on.off("error", failed);
            on.off("exit", ended);
            on.unref();
        };
        const answered = (answer: Checked) => { settle(); resolve(answer); };
        const failed = (error: unknown) => { settle(); reject(error); };
        const ended = (code: number) => failed(new Error(`The thread checking imported password hashes ended (${code})`));
        const giveUp = setTimeout(() => { settle(); resolve(undefined); }, GIVE_UP_MS);
        on.on("message", answered);
        on.on("error", failed);
        on.on("exit", ended);
        on.ref();
        on.postMessage(asked);
    });
}

async function startThread(): Promise<Worker> {
    const { Worker } = await import("node:worker_threads");
    // `require` is this package's own, in the build as under test. None of the
    // process's flags or environment: the thread needs neither.
    const started = new Worker(THREAD, { eval: true, workerData: require.resolve("bcryptjs"), execArgv: [], env: {} });
    // An idle thread that dies takes nothing with it; the next check starts another.
    started.on("error", () => { if (thread === started) thread = undefined; });
    started.unref();
    return started;
}

function endThread(): void {
    const ended = thread;
    thread = undefined;
    ended?.terminate().catch(() => undefined);
}
