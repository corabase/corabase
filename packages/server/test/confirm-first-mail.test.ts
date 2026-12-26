/**
 * With `requireEmailVerification`, what a registration mails and says when the
 * same address is asked for again: at the same moment, and over and over.
 *
 * Nobody has to be signed in to have a confirmation mailed to an address, so
 * that address is limited, as it is on the reset and magic-link routes, which
 * a caller's own address is not. And each mail replaced the link before it, so
 * a double click, or a stranger, voided the one already in the inbox.
 */
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { ApiError } from "../src/api/errors";
import { configureJwt } from "../src/auth/jwt";
import { createAuthLimiters } from "../src/auth/rate-limiter";
import { identityWorld } from "./helpers/identity-world";
import { MemoryAuthStore } from "./helpers/memory-auth-store";
import { patiently } from "./helpers/patiently";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

beforeAll(() => configureJwt({ secret: "confirm-first-mail-secret-at-least-32-chars", accessExpiresIn: "1h" }));

const PASSWORD = "Passw0rd-Person";
const PERSON = "person@corp.com";

let w: Awaited<ReturnType<typeof identityWorld>>;
beforeEach(async () => {
    w = await identityWorld({ requireEmailVerification: true, allowAnonymous: true, limiters: createAuthLimiters() });
});
const register = (email = PERSON) => w.call("POST", "/auth/register", { email, password: PASSWORD });
const mailsTo = (email: string) => w.mails.filter(mail => mail.to === email).length;

describe("registering an address twice at the same moment", () => {
    it("answers both alike, as for an address that has an account", async () => {
        const store = new MemoryAuthStore();
        store.seedUser("admin@corp.com");
        const repo = store.repo();
        // Postgres's unique index: the second of two inserts is refused.
        const createUser = repo.createUser;
        repo.createUser = async (data) => {
            if (await repo.getUserByEmail(data.email)) throw ApiError.conflict("Email already registered", "EMAIL_EXISTS");
            return createUser(data);
        };
        // Both have looked the address up before either writes.
        const lookup = repo.getUserByEmail;
        let looking = 0;
        repo.getUserByEmail = async (email) => {
            const found = await lookup(email);
            looking++;
            while (looking < 2) await new Promise(resolve => setTimeout(resolve, 1));
            return found;
        };
        w = await identityWorld({ authRepository: repo, requireEmailVerification: true, limiters: createAuthLimiters() });

        const [one, two] = await Promise.all([register(), register()]);

        expect(two).toEqual(one);
        expect(one).toMatchObject({ status: 200, json: { confirmationRequired: true } });
        expect([...store.users.values()].filter(user => user.email === PERSON)).toHaveLength(1);
    });
});

describe("asking for the same address again", () => {
    it("leaves the link just mailed working", async () => {
        await register();
        const link = await w.linkTo(PERSON, "verify-email");
        expect((await register()).status).toBe(200);
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(mailsTo(PERSON)).toBe(1);
        expect((await w.call("POST", "/auth/verify-email", { token: link, password: PASSWORD })).status).toBe(200);
    });

    it("mails the link again once it is a minute old", async () => {
        await register();
        await w.linkTo(PERSON, "verify-email");
        const account = [...w.store.users.values()].find(user => user.email === PERSON);
        account!.emailVerificationSentAt = new Date(Date.now() - 61_000);
        await register();
        await new Promise(resolve => setTimeout(resolve, 20));
        await patiently(() => expect(mailsTo(PERSON)).toBe(2));
    });

    it("is refused after five times in fifteen minutes, whether or not it has an account", async () => {
        w.store.seedUser(PERSON, []);
        for (const email of [PERSON, "nobody@corp.com"]) {
            const statuses = [];
            for (let i = 0; i < 6; i++) statuses.push((await register(email)).status);
            expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        }
    });

    it("is refused to a guest too, who can be made again for each try", async () => {
        const statuses = [];
        for (let i = 0; i < 6; i++) {
            const guest = (await w.call("POST", "/auth/anonymous")).json.tokens.accessToken;
            statuses.push((await w.call("POST", "/auth/anonymous/link", { email: "victim@corp.com", password: PASSWORD }, guest)).status);
        }
        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
        expect(mailsTo("victim@corp.com")).toBe(5);
    });
});
