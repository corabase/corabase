/**
 * The refresh cookie, against everything that can happen to it in any order.
 *
 * Nobody changes `cookie-utils.ts` without this: a rule there that is right by
 * itself has more than once signed a visitor in to somebody else's account, or
 * out of their own, together with another. Three promises are checked, in every
 * configuration, by this release alone and beside servers of 0.43:
 *
 * 1. No visitor ends up in a session they did not open themselves.
 * 2. No session of an honest visitor is lost, or swapped for another of theirs.
 * 3. After a sign-out nothing brings a session back.
 *
 * What no server can prevent, and what is accepted while tokens of 0.43 exist,
 * is counted apart and allowed only where it is listed below. Once they are
 * gone, the scene "after", nothing a sibling host does signs anybody in.
 *
 * The seeds are fixed. To run it long, or one seed again:
 *
 *     COOKIE_MODEL_RUNS=2000 COOKIE_MODEL_SEED=7 npx jest test/refresh-cookie-model.test.ts -t racing
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { modelWorld, run, type Known, type Scene, type Setup } from "./helpers/refresh-cookie-model";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => {
    configureJwt({ secret: "refresh-cookie-model-secret-at-least-32-chars", accessExpiresIn: "1h" });
    // The clock alone: the servers' own timers go on.
    jest.useFakeTimers({
        doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"]
    });
});
afterAll(() => { jest.useRealTimers(); });

const origin = "https://shop.example.test";
/** The settings under which a sibling host cannot set the cookie that is trusted. */
const guarded: Record<string, Setup> = {
    "the default cookie": { cookieAuth: {}, origin },
    "a cookieName": { cookieAuth: { cookieName: "app_session" }, origin },
    "a path": { cookieAuth: { path: "/auth" }, origin },
    "a __Host- cookieName": { cookieAuth: { cookieName: "__Host-mine" }, origin }
};
const setups: Record<string, Setup> = {
    ...guarded,
    "a domain": { cookieAuth: { domain: "example.test" }, origin },
    "secure: false": { cookieAuth: { secure: false }, origin },
    "http://localhost": { cookieAuth: {}, origin: "http://localhost" },
    "http://localhost, no __Host- cookies": { cookieAuth: {}, origin: "http://localhost", refusesHostCookies: true },
    "a program": { cookieAuth: {} },
    "a proxy that follows redirects": { cookieAuth: {}, origin, proxied: true }
};

/** Two tabs, as in any release: the answer that lands last is the one the browser keeps. */
const always: Known[] = ["answers of two tabs crossed a sign-in", "a sign-out came late, from a tab with no access token yet"];
const asking: Known[] = [...always, "answer to the question lost for a day"];
const besideOlder: Known[] = [
    ...asking, "beside 0.43, a request or its answer was late or lost", "an older server answered other tabs twice during one question",
    "older server left this one's cookie at sign-out"
];
const scenes: [string, Scene, Known[], Record<string, Setup>][] = [
    ["beside 0.43", { older: true, olderTokens: true, sibling: "none" }, besideOlder, setups],
    ["after the upgrade", { older: false, olderTokens: true, sibling: "none" }, asking, setups],
    ["a patient sibling", { older: false, olderTokens: true, sibling: "patient" }, asking, guarded],
    ["a patient sibling, beside 0.43", { older: true, olderTokens: true, sibling: "patient" }, [...besideOlder, "older server took the sibling's cookie"], guarded],
    ["a racing sibling", { older: false, olderTokens: true, sibling: "racing" }, [...asking, "window: a token of 0.43, by a race", "sibling removed the cookie"], guarded],
    ["a racing sibling, beside 0.43", { older: true, olderTokens: true, sibling: "racing" },
        [...besideOlder, "older server took the sibling's cookie", "window: a token of 0.43, by a race",
            "window: a visitor who is signed in, by a race and a newer token of 0.43", "sibling removed the cookie"], guarded],
    ["a racing sibling, after the last token of 0.43", { older: false, olderTokens: false, sibling: "racing" }, [...always, "sibling removed the cookie"], guarded]
];

/**
 * Every fault found in `cookie-utils.ts` so far, by a seed that found it: some
 * come up once in a thousand runs. A change to the steps of the model makes
 * other runs of these seeds; take each fix back then, and look for a new one.
 */
const caught: [string, string, keyof typeof setups, number][] = [
    ["a cookie an older server replaced during the question", "beside 0.43", "the default cookie", 70000005],
    ["a sign-in an older server answered", "beside 0.43", "the default cookie", 70000018],
    ["the answer to the question lost", "beside 0.43", "the default cookie", 70000041],
    ["the database away during the question", "beside 0.43", "the default cookie", 70000046],
    ["a slow request asked about a dead token", "beside 0.43", "the default cookie", 70000093],
    ["another tab renewed by an older server during the question", "beside 0.43", "the default cookie", 70000179],
    ["a proxy that follows the redirect", "beside 0.43", "a proxy that follows redirects", 70900000],
    ["a sign-out during the question", "a patient sibling", "the default cookie", 70000000],
    ["a no-break space before the name", "a patient sibling", "the default cookie", 70000055],
    ["a second tab on its way back", "a patient sibling", "the default cookie", 70000084],
    ["a form from a page on http", "a patient sibling", "the default cookie", 70000097],
    ["a second tab on its way back after a minute", "a patient sibling", "the default cookie", 90000939],
    ["a visitor who is signed in, their plain cookie removed", "a racing sibling", "the default cookie", 70000051],
    ["a sign-in an older server answered, beside an older cookie", "a patient sibling, beside 0.43", "the default cookie", 90000802],
    ["a form posted over a sign-in an older server answered", "a racing sibling, beside 0.43", "a cookieName", 610101227],
    ["a cookie set to the value of an empty note", "a racing sibling, beside 0.43", "a path", 610202779]
];

const LONG = Number(process.env.COOKIE_MODEL_RUNS ?? 0), SEED = Number(process.env.COOKIE_MODEL_SEED ?? 1);

describe.each(scenes)("%s", (_scene, scene, allowed, configurations) => {
    it.each(Object.entries(configurations))("%s", async (name, setup) => {
        const world = await modelWorld(setup);
        const runs = LONG || (name === "the default cookie" ? 30 : 6);
        const first = (SEED * 100 + Object.keys(setups).indexOf(name)) * 100_000;
        const known: Partial<Record<Known, number>> = {};
        let requests = 0;
        for (let seed = first; seed < first + runs; seed++) {
            const outcome = await run(world, scene, seed, ms => { jest.setSystemTime(ms); });
            requests += outcome.requests;
            if (outcome.broken) {
                const what = `seed ${seed}, promise ${outcome.broken.promise}: ${outcome.broken.what}\n${outcome.broken.log.join("\n")}`;
                if (LONG) process.stderr.write(`BROKEN ${expect.getState().currentTestName}: ${what}\n`);
                throw new Error(what);
            }
            if (outcome.known) known[outcome.known] = (known[outcome.known] ?? 0) + 1;
        }
        if (LONG) process.stderr.write(`${expect.getState().currentTestName}: ${runs} runs, ${requests} requests, ${JSON.stringify(known)}\n`);
        expect(Object.keys(known).filter(reason => !allowed.some(one => one === reason))).toEqual([]);
        // It did something.
        expect(requests).toBeGreaterThan(runs * 10);
    }, LONG ? 3_600_000 : 60_000);
});

describe("a fault this has caught", () => {
    it.each(caught)("%s", async (_what, name, setup, seed) => {
        const scene = scenes.find(([one]) => one === name)?.[1];
        if (!scene) throw new Error(`no scene ${name}`);
        expect((await run(await modelWorld(setups[setup]), scene, seed, ms => { jest.setSystemTime(ms); })).broken).toBeUndefined();
    });
});
